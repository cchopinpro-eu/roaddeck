// RoadDeck Screen : banc d'essai HORS JEU de roaddeck_screen.dll.
//
//   hooktest hook   <url_scene> <sortie.png>   chaîne complète : hook D3D11, texture signature 1024 x 1012 remplacée
//                                               par la texture partagée, image du serveur relue par le « jeu »
//   hooktest render <scene.txt> <sortie.png> [l h]   rendu d'une liste RDS1 (aperçu) avec le moteur de la DLL
//   hooktest bench                              coût du hook sur les créations de textures ordinaires
//   hooktest drawbench <scene.txt> [n]          temps de dessin d'une scène (Direct2D logiciel + copie des pixels)
//   hooktest hud <url_scene> <secondes> [ecran]  masque du HUD du pare-brise (texture signature 1008 x 16) : partagé,
//                                               transparent au départ, puis suit l'état du serveur (affiché / masqué)
//                                               pendant <secondes> ; « ecran » charge aussi un écran GPS (état lu
//                                               dans l'en-tête de scene.txt, sinon dans /ingame/hud.txt)
//
// Le programme joue le rôle du jeu : il crée son périphérique D3D11 puis la texture « écran » de la taille signature
// (immuable, avec son image d'attente), comme le chargeur de textures du jeu.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <d3d11.h>
#include <wincodec.h>
#include <chrono>
#include <cstdio>
#include <string>
#include <vector>

typedef int(__cdecl *PFN_start)(const wchar_t *, int);
typedef void(__cdecl *PFN_stop)(unsigned long long *, int *);
typedef unsigned long long(__cdecl *PFN_frames)();
typedef int(__cdecl *PFN_render)(const wchar_t *, const wchar_t *, unsigned, unsigned);

static HMODULE load_dll()
{
    wchar_t exe[MAX_PATH];
    GetModuleFileNameW(nullptr, exe, MAX_PATH);
    std::wstring p = exe;
    p = p.substr(0, p.find_last_of(L"\\/") + 1) + L"roaddeck_screen.dll";
    HMODULE m = LoadLibraryW(p.c_str());
    if (!m) fwprintf(stderr, L"DLL introuvable : %s\n", p.c_str());
    return m;
}

static bool save_png(const wchar_t *file, const uint8_t *bgra, UINT w, UINT h, UINT pitch)
{
    IWICImagingFactory *f = nullptr;
    if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&f)))) return false;
    IWICStream *st = nullptr; IWICBitmapEncoder *enc = nullptr; IWICBitmapFrameEncode *fr = nullptr;
    WICPixelFormatGUID fmt = GUID_WICPixelFormat32bppBGRA;
    bool ok = SUCCEEDED(f->CreateStream(&st)) && SUCCEEDED(st->InitializeFromFilename(file, GENERIC_WRITE)) &&
              SUCCEEDED(f->CreateEncoder(GUID_ContainerFormatPng, nullptr, &enc)) && SUCCEEDED(enc->Initialize(st, WICBitmapEncoderNoCache)) &&
              SUCCEEDED(enc->CreateNewFrame(&fr, nullptr)) && SUCCEEDED(fr->Initialize(nullptr)) && SUCCEEDED(fr->SetSize(w, h)) &&
              SUCCEEDED(fr->SetPixelFormat(&fmt)) && SUCCEEDED(fr->WritePixels(h, pitch, pitch * h, const_cast<BYTE *>(bgra))) &&
              SUCCEEDED(fr->Commit()) && SUCCEEDED(enc->Commit());
    if (fr) fr->Release(); if (enc) enc->Release(); if (st) st->Release(); f->Release();
    return ok;
}

struct Game {
    ID3D11Device *dev = nullptr;
    ID3D11DeviceContext *ctx = nullptr;
    bool init()
    {
        HRESULT hr = D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &dev, nullptr, &ctx);
        if (FAILED(hr)) hr = D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_WARP, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &dev, nullptr, &ctx);
        return SUCCEEDED(hr);
    }
};

static bool read_center(Game &g, ID3D11Texture2D *t, const wchar_t *png, uint8_t out[4])
{
    D3D11_TEXTURE2D_DESC td;
    t->GetDesc(&td);
    D3D11_TEXTURE2D_DESC sd = td;
    sd.MipLevels = 1; sd.BindFlags = 0; sd.MiscFlags = 0; sd.Usage = D3D11_USAGE_STAGING; sd.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    ID3D11Texture2D *staging = nullptr;
    if (FAILED(g.dev->CreateTexture2D(&sd, nullptr, &staging))) return false;
    g.ctx->CopySubresourceRegion(staging, 0, 0, 0, 0, t, 0, nullptr);
    D3D11_MAPPED_SUBRESOURCE ms;
    bool ok = false;
    if (SUCCEEDED(g.ctx->Map(staging, 0, D3D11_MAP_READ, 0, &ms))) {
        const uint8_t *p = (const uint8_t *)ms.pData;
        // point de la bande du bas de la zone sûre (barre d'infos), pas un pixel de route
        const uint8_t *c = p + (td.Height / 2) * ms.RowPitch + (td.Width / 2) * 4;
        memcpy(out, c, 4);
        ok = !png || save_png(png, p, td.Width, td.Height, ms.RowPitch);
        g.ctx->Unmap(staging, 0);
    }
    staging->Release();
    return ok;
}

static ID3D11Texture2D *game_texture(Game &g, UINT w, UINT h, uint32_t color, std::vector<uint32_t> &px)
{
    px.assign(size_t(w) * h, color);
    D3D11_TEXTURE2D_DESC td = {};
    td.Width = w; td.Height = h; td.MipLevels = 1; td.ArraySize = 1; td.Format = DXGI_FORMAT_B8G8R8A8_UNORM_SRGB;
    td.SampleDesc.Count = 1; td.Usage = D3D11_USAGE_IMMUTABLE; td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    D3D11_SUBRESOURCE_DATA sd = {px.data(), w * 4, 0};
    ID3D11Texture2D *t = nullptr;
    HRESULT hr = g.dev->CreateTexture2D(&td, &sd, &t);
    return SUCCEEDED(hr) ? t : nullptr;
}

static int cmd_hook(const wchar_t *url, const wchar_t *png)
{
    Game g;
    if (!g.init()) { printf("ECHEC : D3D11CreateDevice\n"); return 1; }
    HMODULE m = load_dll();
    if (!m) return 1;
    auto start = (PFN_start)GetProcAddress(m, "rds_test_start");
    auto stop = (PFN_stop)GetProcAddress(m, "rds_test_stop");
    auto uploads = (PFN_frames)GetProcAddress(m, "rds_test_uploads");
    if (!start(url, 10)) { printf("ECHEC : hook non pose\n"); return 1; }
    int rc = 0;

    // 1. texture ordinaire : inchangée
    std::vector<uint32_t> px0, px1, px2;
    ID3D11Texture2D *other = game_texture(g, 1024, 1024, 0xff00ff00, px0);
    D3D11_TEXTURE2D_DESC d;
    other->GetDesc(&d);
    printf("texture ordinaire : misc=%u usage=%d -> %s\n", d.MiscFlags, (int)d.Usage, d.MiscFlags == 0 ? "inchangee (OK)" : "MODIFIEE (ECHEC)");
    if (d.MiscFlags) rc = 1;

    // 2. texture signature, comme le jeu la charge depuis screen.dds (immuable, image d'attente bleue)
    ID3D11Texture2D *screen = game_texture(g, 1024, 1012, 0xff2050c0, px1);
    if (!screen) { printf("ECHEC : creation de la texture signature\n"); return 1; }
    screen->GetDesc(&d);
    printf("texture signature : %ux%u mips=%u misc=0x%x usage=%d -> %s\n", d.Width, d.Height, d.MipLevels, d.MiscFlags, (int)d.Usage,
           (d.MiscFlags & D3D11_RESOURCE_MISC_SHARED) ? "partagee RoadDeck (OK)" : "ordinaire (ECHEC)");
    if (!(d.MiscFlags & D3D11_RESOURCE_MISC_SHARED)) rc = 1;
    // le jeu crée sa vue avec 1 niveau de mip, comme pour son image d'origine
    D3D11_SHADER_RESOURCE_VIEW_DESC vd = {};
    vd.Format = DXGI_FORMAT_B8G8R8A8_UNORM_SRGB; vd.ViewDimension = D3D11_SRV_DIMENSION_TEXTURE2D; vd.Texture2D.MipLevels = 1;
    ID3D11ShaderResourceView *srv = nullptr;
    HRESULT hr = g.dev->CreateShaderResourceView(screen, &vd, &srv);
    printf("vue du jeu (1 mip) : %s\n", SUCCEEDED(hr) ? "OK" : "ECHEC");
    if (FAILED(hr)) rc = 1;
    uint8_t c[4];
    read_center(g, screen, nullptr, c);
    printf("pixel central juste apres creation (image d'attente attendue 192 80 32) : %u %u %u %u\n", c[0], c[1], c[2], c[3]);

    // 3. le fil de la DLL dessine l'image du serveur dans la texture partagée
    const auto t0 = std::chrono::steady_clock::now();
    while (uploads() < 6 && std::chrono::steady_clock::now() - t0 < std::chrono::seconds(6)) {
        g.ctx->PSSetShaderResources(0, 1, &srv);   // le jeu continue de dessiner pendant ce temps
        Sleep(16);
    }
    Sleep(200);
    printf("images envoyees par la DLL : %llu\n", uploads());
    if (!read_center(g, screen, png, c)) { printf("ECHEC : relecture\n"); rc = 1; }
    else {
        const bool placeholder = c[0] == 192 && c[1] == 80 && c[2] == 32;
        printf("pixel central relu par le peripherique du jeu : %u %u %u %u -> %s\n", c[0], c[1], c[2], c[3], placeholder ? "image d'attente (ECHEC)" : "image RoadDeck (OK)");
        wprintf(L"image relue : %s\n", png);
        if (placeholder || uploads() < 2) rc = 1;
    }

    // 4. deuxième écran (autre camion / rechargement) : même texture partagée
    ID3D11Texture2D *screen2 = game_texture(g, 1024, 1012, 0xff2050c0, px2);
    screen2->GetDesc(&d);
    printf("deuxieme texture signature : %s\n", (d.MiscFlags & D3D11_RESOURCE_MISC_SHARED) ? "partagee (OK)" : "ECHEC");
    if (!(d.MiscFlags & D3D11_RESOURCE_MISC_SHARED)) rc = 1;

    unsigned long long n = 0;
    int screens = 0;
    stop(&n, &screens);
    // après arrêt : créations d'origine
    ID3D11Texture2D *after = game_texture(g, 1024, 1012, 0xff2050c0, px2);
    after->GetDesc(&d);
    printf("apres arret : %s ; ecrans branches : %d, images : %llu\n", d.MiscFlags ? "ECHEC (encore partagee)" : "texture d'origine (OK)", screens, n);
    if (d.MiscFlags) rc = 1;
    printf(rc ? "RESULTAT : ECHEC\n" : "RESULTAT : OK\n");
    return rc;
}

// Alpha du pixel (x, y) de la texture t, relu par le périphérique du « jeu » (-1 si échec)
static int read_alpha(Game &g, ID3D11Texture2D *t, UINT x, UINT y)
{
    D3D11_TEXTURE2D_DESC sd;
    t->GetDesc(&sd);
    sd.MipLevels = 1; sd.BindFlags = 0; sd.MiscFlags = 0; sd.Usage = D3D11_USAGE_STAGING; sd.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    ID3D11Texture2D *staging = nullptr;
    if (FAILED(g.dev->CreateTexture2D(&sd, nullptr, &staging))) return -1;
    g.ctx->CopySubresourceRegion(staging, 0, 0, 0, 0, t, 0, nullptr);
    D3D11_MAPPED_SUBRESOURCE ms;
    int a = -1;
    if (SUCCEEDED(g.ctx->Map(staging, 0, D3D11_MAP_READ, 0, &ms))) {
        const uint8_t *p = (const uint8_t *)ms.pData + y * ms.RowPitch + x * 4;
        a = (p[0] == 0 && p[1] == 0 && p[2] == 0) ? p[3] : 1000 + p[3];   // RVB toujours noirs
        g.ctx->Unmap(staging, 0);
    }
    staging->Release();
    return a;
}

static int cmd_hud(const wchar_t *url, int seconds, bool withScreen)
{
    Game g;
    if (!g.init()) { printf("ECHEC : D3D11CreateDevice\n"); return 1; }
    HMODULE m = load_dll();
    if (!m) return 1;
    auto start = (PFN_start)GetProcAddress(m, "rds_test_start");
    auto stop = (PFN_stop)GetProcAddress(m, "rds_test_stop");
    if (!start(url, 10)) { printf("ECHEC : hook non pose\n"); return 1; }
    int rc = 0;
    std::vector<uint32_t> px0, px1;
    ID3D11Texture2D *screen = withScreen ? game_texture(g, 1024, 1012, 0xff2050c0, px1) : nullptr;
    // masque comme le jeu le charge depuis mask.dds d'un HUD compatible : immuable, entièrement transparent
    ID3D11Texture2D *mask = game_texture(g, 1008, 16, 0x00000000, px0);
    if (!mask) { printf("ECHEC : creation du masque\n"); return 1; }
    D3D11_TEXTURE2D_DESC d;
    mask->GetDesc(&d);
    const bool shared = (d.MiscFlags & D3D11_RESOURCE_MISC_SHARED) != 0;
    printf("masque du HUD %ux%u : %s%s\n", d.Width, d.Height, shared ? "partage RoadDeck (OK)" : "ordinaire (ECHEC)", withScreen ? " ; ecran GPS charge" : " ; sans ecran GPS");
    if (!shared) rc = 1;
    int last = read_alpha(g, mask, d.Width / 2, d.Height / 2);
    printf("t=0.0 s : alpha %d (%s)\n", last, last == 0 ? "transparent : HUD affiche" : last == 255 ? "noir opaque : HUD masque" : "?");
    std::string seq = std::to_string(last);
    const auto t0 = std::chrono::steady_clock::now();
    while (std::chrono::steady_clock::now() - t0 < std::chrono::seconds(seconds)) {
        Sleep(50);
        const int a = read_alpha(g, mask, (GetTickCount() / 50) % d.Width, (GetTickCount() / 50) % d.Height);   // pixel quelconque : uniforme
        if (a != last) {
            const double t = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
            printf("t=%.1f s : alpha %d (%s)\n", t, a, a == 0 ? "transparent : HUD affiche" : a == 255 ? "noir opaque : HUD masque" : "INATTENDU");
            if (a != 0 && a != 255) rc = 1;
            last = a;
            seq += ">" + std::to_string(a);
        }
    }
    unsigned long long n = 0;
    int screens = 0;
    stop(&n, &screens);
    printf("sequence : %s\n", seq.c_str());
    if (screen) screen->Release();
    mask->Release();
    printf(rc ? "RESULTAT : ECHEC\n" : "RESULTAT : OK\n");
    return rc;
}

static int cmd_render(const wchar_t *scene, const wchar_t *png, unsigned w, unsigned h)
{
    HMODULE m = load_dll();
    if (!m) return 1;
    auto render = (PFN_render)GetProcAddress(m, "rds_render_file");
    int n = render(scene, png, w, h);
    printf("commandes dessinees : %d\n", n);
    return n < 0 ? 1 : 0;
}

static int cmd_bench()
{
    Game g;
    if (!g.init()) return 1;
    std::vector<uint32_t> px;
    auto run = [&](const char *label) {
        const int N = 3000;
        auto t0 = std::chrono::steady_clock::now();
        for (int i = 0; i < N; i++) { ID3D11Texture2D *t = game_texture(g, 64, 64, 0xff00ff00, px); if (t) t->Release(); }
        double us = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - t0).count() / N;
        printf("%-10s CreateTexture2D 64x64 : %.2f us\n", label, us);
    };
    run("sans hook");
    HMODULE m = load_dll();
    if (!m) return 1;
    auto start = (PFN_start)GetProcAddress(m, "rds_test_start");
    auto stop = (PFN_stop)GetProcAddress(m, "rds_test_stop");
    start(L"http://127.0.0.1:9/ingame/scene.txt", 1);
    run("avec hook");
    stop(nullptr, nullptr);
    return 0;
}

int wmain(int argc, wchar_t **argv)
{
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (argc >= 4 && !wcscmp(argv[1], L"hook")) return cmd_hook(argv[2], argv[3]);
    if (argc >= 4 && !wcscmp(argv[1], L"render")) return cmd_render(argv[2], argv[3], argc >= 6 ? _wtoi(argv[4]) : 1024, argc >= 6 ? _wtoi(argv[5]) : 1012);
    if (argc >= 2 && !wcscmp(argv[1], L"bench")) return cmd_bench();
    if (argc >= 4 && !wcscmp(argv[1], L"hud")) return cmd_hud(argv[2], _wtoi(argv[3]), argc >= 5 && !wcscmp(argv[4], L"ecran"));
    if (argc >= 3 && !wcscmp(argv[1], L"drawbench")) {
        HMODULE m = load_dll();
        auto bench = m ? (double(__cdecl *)(const wchar_t *, unsigned, unsigned, int))GetProcAddress(m, "rds_bench_file") : nullptr;
        if (!bench) return 1;
        const double us = bench(argv[2], 1024, 1012, argc >= 4 ? _wtoi(argv[3]) : 20);
        printf("dessin 1024x1012 : %.1f ms\n", us / 1000);
        return us < 0;
    }
    printf("usage : hooktest hook <url> <png> | hud <url> <secondes> [ecran] | render <scene.txt> <png> [l h] | bench | drawbench <scene.txt> [n]\n");
    return 2;
}
