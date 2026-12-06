// RoadDeck Screen : affiche la carte et le guidage RoadDeck sur l'écran GPS de la cabine d'ETS2 / ATS.
//
// Principe (voir mod-screen/README.md) :
//  1. Le mod RoadDeck_Screen.scs remplace /material/ui/dashboard/bare_map.mat (l'image de carte que les UI GPS
//     du jeu affichent) par une texture à lui, /material/ui/roaddeck_screen/screen.tobj : 1024 x 1012 px,
//     B8G8R8A8_UNORM_SRGB, 1 niveau de mip. Cette taille n'existe nulle part ailleurs dans le jeu : c'est la
//     « signature » de l'écran RoadDeck. Sans la DLL, le jeu affiche simplement cette image (message d'aide).
//  2. Cette DLL, chargée par le jeu comme un plugin de télémétrie du SDK officiel (bin/win_x64/plugins), pose un
//     hook sur ID3D11Device::CreateTexture2D (table virtuelle statique de d3d11.dll, commune à tous les
//     périphériques ; aucune bibliothèque tierce, aucun patch de code). Quand le jeu crée la texture signature,
//     la DLL crée à la place une texture PARTAGÉE (D3D11_RESOURCE_MISC_SHARED) sur son propre périphérique
//     D3D11, sur la même carte graphique, et rend au jeu l'ouverture de cette texture sur le périphérique du jeu.
//  3. Un fil de travail récupère ~10 fois par seconde la « liste de dessin » RDS1 du serveur RoadDeck
//     (GET http://127.0.0.1:8080/ingame/scene.txt, voir server/ingame.js), la dessine en mémoire avec
//     Direct2D/DirectWrite (rendu logiciel WIC) et la copie dans la texture partagée sur SON périphérique
//     (UpdateSubresource + GenerateMips + Flush). Le contexte de rendu du jeu n'est jamais utilisé par la DLL :
//     aucun appel D3D11 dans le fil de rendu du jeu, aucun hook appelé à chaque image.
//
//  4. HUD vitesse du pare-brise (HUD d'accessoire compatible, facultatif, non fourni) : son UI se termine par une image plein cadre qui
//     pointe vers une 2e texture signature, MASK_W x MASK_H (« masque »). La DLL la remplace de la même façon par une
//     texture partagée, entièrement transparente (HUD affiché, défaut) ou noir opaque (HUD masqué : noir = invisible sur
//     le verre au matériau additif). L'état vient du serveur (en-tête X-RoadDeck-Hud de scene.txt, ou /ingame/hud.txt
//     quand aucun écran GPS RoadDeck n'est chargé), réglé dans l'appli ; serveur injoignable = HUD affiché.
//
// Sécurité : aucune exception ne remonte dans le jeu (en cas d'échec, la création d'origine est faite) ; si
// D3D11 n'est pas utilisé (OpenGL), rien n'est posé ; le module est épinglé (jamais déchargé) pour que l'entrée
// de vtable reste valide ; l'état survit aux rechargements du plugin (changement de profil).
// Journal : game.log (préfixe [RoadDeck Screen]) et %LOCALAPPDATA%\RoadDeck\roaddeck_screen.log.

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <d3d11.h>
#include <dxgi.h>
#include <d2d1.h>
#include <dwrite_3.h>
#include <wincodec.h>
#include <winhttp.h>
#include <shlobj.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#ifdef RDS_INTER
#include "inter_fonts.h"   // généré par tools/make_fonts.py (police de l'appli, intégrée à la DLL)
#endif

#include "scssdk_telemetry.h"
#include "eurotrucks2/scssdk_eut2.h"
#include "amtrucks/scssdk_ats.h"

#pragma comment(lib, "d3d11.lib")
#pragma comment(lib, "dxgi.lib")
#pragma comment(lib, "d2d1.lib")
#pragma comment(lib, "dwrite.lib")
#pragma comment(lib, "windowscodecs.lib")
#pragma comment(lib, "winhttp.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "shell32.lib")

#define RDS_VERSION "1.1.0"

namespace {

// ----------------------------------------------------------------------------------------------- réglages

// Signature de la texture de l'écran (doit correspondre à mod-screen/tools/build_mod.py)
constexpr UINT SIG_W = 1024, SIG_H = 1012;
// Signature de la texture « masque » du HUD du pare-brise (voir mod-screen/README.md : HUD de pare-brise compatible)
constexpr UINT MASK_W = 1008, MASK_H = 16;

struct Config {
    std::wstring url = L"http://127.0.0.1:8080/ingame/scene.txt";
    int fps = 10;
    bool enabled = true;
    int zoom = 100;          // échelle de la carte en % (50 à 250 ; > 100 = vue plus large)
    bool lisible = true;     // « Grande lisibilité » : bandeau et textes 2x, carte rapprochée (server/ingame.js)
};
Config g_cfg;

// ----------------------------------------------------------------------------------------------- journal

std::mutex g_logMutex;
std::vector<std::pair<scs_log_type_t, std::string>> g_logQueue;   // vers game.log, vidé sur le fil du jeu
scs_log_t g_scsLog = nullptr;
std::wstring g_logPath;

void log_file(const char *line)
{
    if (g_logPath.empty()) return;
    FILE *f = nullptr;
    if (_wfopen_s(&f, g_logPath.c_str(), L"a") != 0 || !f) return;
    SYSTEMTIME t;
    GetLocalTime(&t);
    fprintf(f, "%02d:%02d:%02d.%03d %s\n", t.wHour, t.wMinute, t.wSecond, t.wMilliseconds, line);
    fclose(f);
}

// Message pour game.log (mis en file : l'API de log du SDK n'est appelée que depuis le fil du jeu)
void logf(scs_log_type_t type, const char *fmt, ...)
{
    char buf[1024];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    std::lock_guard<std::mutex> lock(g_logMutex);
    log_file(buf);
    if (g_logQueue.size() < 64) g_logQueue.emplace_back(type, std::string("[RoadDeck Screen] ") + buf);
}

void flush_log()
{
    std::vector<std::pair<scs_log_type_t, std::string>> q;
    {
        std::lock_guard<std::mutex> lock(g_logMutex);
        q.swap(g_logQueue);
    }
    if (g_scsLog) for (auto &m : q) g_scsLog(m.first, m.second.c_str());
}

template <class T> void release(T *&p) { if (p) { p->Release(); p = nullptr; } }

// ----------------------------------------------------------------------------------------------- texture partagée

// Notre périphérique (même carte graphique que le jeu) et la texture partagée. Protégés par g_gpu.
std::mutex g_gpu;
ID3D11Device *g_ourDev = nullptr;
ID3D11DeviceContext *g_ourCtx = nullptr;
LUID g_ourLuid = {};
ID3D11Texture2D *g_ourTex = nullptr;
HANDLE g_shared = nullptr;
DXGI_FORMAT g_ourFmt = DXGI_FORMAT_UNKNOWN;
bool g_ourMips = false;
std::vector<uint8_t> g_placeholder;          // image d'attente du mod (données initiales du jeu)
std::atomic<int> g_screens{0};               // textures signature servies au jeu
std::atomic<bool> g_enabled{false};
std::atomic<bool> g_paused{true};            // jeu en pause / menus (événements du SDK)
std::atomic<uint64_t> g_uploads{0};
// Masque du HUD du pare-brise (sous g_gpu, sauf les atomiques)
ID3D11Texture2D *g_maskTex = nullptr;
HANDLE g_maskShared = nullptr;
DXGI_FORMAT g_maskFmt = DXGI_FORMAT_UNKNOWN;
int g_maskApplied = -1;                      // état écrit dans le masque : 1 = HUD affiché, 0 = masqué, -1 = rien
std::atomic<int> g_masks{0};                 // textures masque servies au jeu
std::atomic<bool> g_hudShown{true};          // état voulu (serveur) ; affiché par défaut

using PFN_CreateTexture2D = HRESULT(STDMETHODCALLTYPE *)(ID3D11Device *, const D3D11_TEXTURE2D_DESC *, const D3D11_SUBRESOURCE_DATA *, ID3D11Texture2D **);
void **g_slot = nullptr;
PFN_CreateTexture2D g_origCreate = nullptr;
thread_local bool t_inside = false;          // nos propres créations ne repassent pas par la reconnaissance

bool is_signature(const D3D11_TEXTURE2D_DESC *d, UINT W = SIG_W, UINT H = SIG_H)
{
    if (!d || d->Width != W || d->Height != H || d->ArraySize != 1 || d->MipLevels != 1 || d->SampleDesc.Count != 1) return false;
    // texture d'image à échantillonner (pas une copie de relecture, ni une cible de rendu)
    if (!(d->BindFlags & D3D11_BIND_SHADER_RESOURCE) || (d->BindFlags & (D3D11_BIND_RENDER_TARGET | D3D11_BIND_UNORDERED_ACCESS | D3D11_BIND_DEPTH_STENCIL))) return false;
    if (d->Usage == D3D11_USAGE_STAGING || d->CPUAccessFlags || (d->MiscFlags & ~D3D11_RESOURCE_MISC_RESOURCE_CLAMP)) return false;
    switch (d->Format) {
    case DXGI_FORMAT_B8G8R8A8_UNORM_SRGB: case DXGI_FORMAT_B8G8R8A8_UNORM: case DXGI_FORMAT_B8G8R8A8_TYPELESS:
    case DXGI_FORMAT_R8G8B8A8_UNORM_SRGB: case DXGI_FORMAT_R8G8B8A8_UNORM: case DXGI_FORMAT_R8G8B8A8_TYPELESS:
        return true;
    default:
        return false;
    }
}

inline bool is_mask(const D3D11_TEXTURE2D_DESC *d) { return is_signature(d, MASK_W, MASK_H); }

inline bool is_rgba(DXGI_FORMAT f)
{
    return f == DXGI_FORMAT_R8G8B8A8_UNORM_SRGB || f == DXGI_FORMAT_R8G8B8A8_UNORM || f == DXGI_FORMAT_R8G8B8A8_TYPELESS;
}

// Envoie une image (BGRA ou RGBA selon g_ourFmt, de haut en bas) dans la texture partagée. Sous g_gpu.
void upload_locked(const uint8_t *px)
{
    if (!g_ourCtx || !g_ourTex || !px) return;
    g_ourCtx->UpdateSubresource(g_ourTex, 0, nullptr, px, SIG_W * 4, 0);
    if (g_ourMips) {
        // GenerateMips demande une vue : créée à la volée (rare : une par image)
        ID3D11ShaderResourceView *v = nullptr;
        if (SUCCEEDED(g_ourDev->CreateShaderResourceView(g_ourTex, nullptr, &v))) { g_ourCtx->GenerateMips(v); v->Release(); }
    }
    g_ourCtx->Flush();
    g_uploads++;
}

// Prépare notre périphérique, sur la carte graphique du périphérique du jeu. Sous g_gpu.
bool ensure_device(ID3D11Device *game)
{
    IDXGIDevice *dxgi = nullptr;
    IDXGIAdapter *adapter = nullptr;
    if (FAILED(game->QueryInterface(__uuidof(IDXGIDevice), reinterpret_cast<void **>(&dxgi))) || FAILED(dxgi->GetAdapter(&adapter))) {
        release(dxgi);
        logf(SCS_LOG_TYPE_error, "carte graphique du jeu introuvable");
        return false;
    }
    DXGI_ADAPTER_DESC ad;
    adapter->GetDesc(&ad);
    release(dxgi);
    const bool sameGpu = g_ourDev && memcmp(&ad.AdapterLuid, &g_ourLuid, sizeof(LUID)) == 0;
    if (!sameGpu) {
        release(g_ourTex); release(g_maskTex); release(g_ourCtx); release(g_ourDev);
        g_shared = g_maskShared = nullptr;
        g_maskApplied = -1;
        const D3D_FEATURE_LEVEL fl[] = {D3D_FEATURE_LEVEL_11_0};
        HRESULT hr = D3D11CreateDevice(adapter, D3D_DRIVER_TYPE_UNKNOWN, nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT, fl, 1, D3D11_SDK_VERSION, &g_ourDev, nullptr, &g_ourCtx);
        if (FAILED(hr)) {
            release(adapter);
            logf(SCS_LOG_TYPE_error, "peripherique D3D11 de RoadDeck impossible (0x%08lx)", (unsigned long)hr);
            return false;
        }
        g_ourLuid = ad.AdapterLuid;
        char name[128] = {};
        WideCharToMultiByte(CP_UTF8, 0, ad.Description, -1, name, sizeof name - 1, nullptr, nullptr);
        logf(SCS_LOG_TYPE_message, "peripherique D3D11 de RoadDeck cree sur %s", name);
    }
    release(adapter);
    return true;
}

// Prépare la texture partagée de l'écran GPS pour le périphérique du jeu. Sous g_gpu.
bool ensure_shared(ID3D11Device *game, DXGI_FORMAT fmt)
{
    if (!ensure_device(game)) return false;
    if (g_ourTex && g_ourFmt == fmt) return true;
    release(g_ourTex);
    g_shared = nullptr;
    D3D11_TEXTURE2D_DESC td = {};
    td.Width = SIG_W;
    td.Height = SIG_H;
    td.MipLevels = 0;                       // chaîne complète : les écrans GPS réduisent l'image
    td.ArraySize = 1;
    td.Format = fmt;
    td.SampleDesc.Count = 1;
    td.Usage = D3D11_USAGE_DEFAULT;
    td.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
    td.MiscFlags = D3D11_RESOURCE_MISC_SHARED | D3D11_RESOURCE_MISC_GENERATE_MIPS;
    HRESULT hr = g_ourDev->CreateTexture2D(&td, nullptr, &g_ourTex);
    g_ourMips = SUCCEEDED(hr);
    if (FAILED(hr)) {   // certaines cartes refusent les mips sur une texture partagée
        td.MipLevels = 1;
        td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
        td.MiscFlags = D3D11_RESOURCE_MISC_SHARED;
        hr = g_ourDev->CreateTexture2D(&td, nullptr, &g_ourTex);
    }
    if (FAILED(hr)) { logf(SCS_LOG_TYPE_error, "texture partagee impossible (0x%08lx)", (unsigned long)hr); return false; }
    IDXGIResource *res = nullptr;
    if (FAILED(g_ourTex->QueryInterface(__uuidof(IDXGIResource), reinterpret_cast<void **>(&res))) || FAILED(res->GetSharedHandle(&g_shared))) {
        release(res); release(g_ourTex);
        logf(SCS_LOG_TYPE_error, "poignee de partage indisponible");
        return false;
    }
    release(res);
    g_ourFmt = fmt;
    logf(SCS_LOG_TYPE_message, "texture partagee %ux%u %s%s prete", SIG_W, SIG_H, is_rgba(fmt) ? "RGBA" : "BGRA", g_ourMips ? " avec mips" : "");
    return true;
}

// Masque du HUD du pare-brise : pixels uniformes, noir opaque (HUD masqué) ou entièrement transparents (affiché).
// L'ordre BGRA / RGBA est indifférent : seule la composante alpha (4e octet) change.
std::vector<uint8_t> mask_pixels(bool shown)
{
    std::vector<uint8_t> px(size_t(MASK_W) * MASK_H * 4, 0);
    if (!shown) for (size_t i = 3; i < px.size(); i += 4) px[i] = 255;
    return px;
}

// Écrit l'état voulu dans le masque s'il a changé. Sous g_gpu.
void apply_mask_locked()
{
    if (!g_ourCtx || !g_maskTex) return;
    const bool shown = g_hudShown.load();
    if (g_maskApplied == (shown ? 1 : 0)) return;
    const auto px = mask_pixels(shown);
    g_ourCtx->UpdateSubresource(g_maskTex, 0, nullptr, px.data(), MASK_W * 4, 0);
    g_ourCtx->Flush();
    if (g_maskApplied != -1 || !shown) logf(SCS_LOG_TYPE_message, "HUD du pare-brise %s", shown ? "affiche" : "masque");
    g_maskApplied = shown ? 1 : 0;
}

// Prépare la texture partagée du masque (1 niveau, pas de mips : image uniforme). Sous g_gpu.
bool ensure_mask(ID3D11Device *game, DXGI_FORMAT fmt)
{
    if (!ensure_device(game)) return false;
    if (g_maskTex && g_maskFmt == fmt) return true;
    release(g_maskTex);
    g_maskShared = nullptr;
    D3D11_TEXTURE2D_DESC td = {};
    td.Width = MASK_W;
    td.Height = MASK_H;
    td.MipLevels = 1;
    td.ArraySize = 1;
    td.Format = fmt;
    td.SampleDesc.Count = 1;
    td.Usage = D3D11_USAGE_DEFAULT;
    td.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    td.MiscFlags = D3D11_RESOURCE_MISC_SHARED;
    const bool shown = g_hudShown.load();
    const auto px = mask_pixels(shown);
    D3D11_SUBRESOURCE_DATA sd = {px.data(), MASK_W * 4, 0};
    HRESULT hr = g_ourDev->CreateTexture2D(&td, &sd, &g_maskTex);
    if (FAILED(hr)) { logf(SCS_LOG_TYPE_error, "texture masque du HUD impossible (0x%08lx)", (unsigned long)hr); return false; }
    IDXGIResource *res = nullptr;
    if (FAILED(g_maskTex->QueryInterface(__uuidof(IDXGIResource), reinterpret_cast<void **>(&res))) || FAILED(res->GetSharedHandle(&g_maskShared))) {
        release(res); release(g_maskTex);
        g_maskShared = nullptr;
        logf(SCS_LOG_TYPE_error, "poignee de partage du masque indisponible");
        return false;
    }
    release(res);
    g_ourCtx->Flush();
    g_maskFmt = fmt;
    g_maskApplied = shown ? 1 : 0;
    return true;
}

// Diagnostic : textures aux proportions de la signature mais refusées (réduction de qualité des textures,
// autre format, mips ajoutés par le jeu...) : décrites dans le journal pour adapter la reconnaissance.
std::atomic<int> g_nearLogged{0};
void log_near_signature(const D3D11_TEXTURE2D_DESC *d)
{
    if (!d || d->Width == d->Height || d->Width < 64 || d->Width > 4096) return;
    const long long diff = (long long)d->Height * SIG_W - (long long)d->Width * SIG_H;
    if (diff < -(long long)d->Width * 2 || diff > (long long)d->Width * 2) return;   // proportions 1024/1012 à 0,2 % près
    if (g_nearLogged.fetch_add(1) >= 5) return;
    logf(SCS_LOG_TYPE_warning, "texture proche de la signature non reconnue : %ux%u mips=%u fmt=%d usage=%d bind=0x%x misc=0x%x cpu=0x%x",
         d->Width, d->Height, d->MipLevels, (int)d->Format, (int)d->Usage, d->BindFlags, d->MiscFlags, d->CPUAccessFlags);
}

HRESULT STDMETHODCALLTYPE hk_CreateTexture2D(ID3D11Device *dev, const D3D11_TEXTURE2D_DESC *desc, const D3D11_SUBRESOURCE_DATA *init, ID3D11Texture2D **out)
{
    if (!t_inside && desc && desc->Width != desc->Height && !is_signature(desc)) log_near_signature(desc);
    if (t_inside || !g_enabled.load(std::memory_order_relaxed) || !out) return g_origCreate(dev, desc, init, out);
    if (is_mask(desc)) {
        // masque du HUD du pare-brise (HUD d'accessoire compatible, facultatif)
        t_inside = true;
        ID3D11Texture2D *opened = nullptr;
        try {
            std::lock_guard<std::mutex> lock(g_gpu);
            if (ensure_mask(dev, desc->Format)) {
                HRESULT hr = dev->OpenSharedResource(g_maskShared, __uuidof(ID3D11Texture2D), reinterpret_cast<void **>(&opened));
                if (FAILED(hr)) { opened = nullptr; logf(SCS_LOG_TYPE_error, "ouverture du masque du HUD impossible (0x%08lx)", (unsigned long)hr); }
            }
        } catch (...) {
            opened = nullptr;
        }
        t_inside = false;
        if (!opened) return g_origCreate(dev, desc, init, out);   // repli : masque transparent du mod (HUD affiché)
        *out = opened;
        const int n = ++g_masks;
        logf(SCS_LOG_TYPE_message, "HUD du pare-brise branche (texture masque %d) : %s", n, g_hudShown.load() ? "affiche" : "masque");
        return S_OK;
    }
    if (!is_signature(desc)) return g_origCreate(dev, desc, init, out);
    t_inside = true;
    ID3D11Texture2D *opened = nullptr;
    try {
        std::lock_guard<std::mutex> lock(g_gpu);
        if (ensure_shared(dev, desc->Format)) {
            if (init && init->pSysMem && init->SysMemPitch >= SIG_W * 4) {
                // image d'attente du mod : affichée tant que la DLL n'a rien dessiné
                g_placeholder.resize(size_t(SIG_W) * SIG_H * 4);
                for (UINT y = 0; y < SIG_H; y++)
                    memcpy(&g_placeholder[size_t(y) * SIG_W * 4], static_cast<const uint8_t *>(init->pSysMem) + size_t(y) * init->SysMemPitch, SIG_W * 4);
                if (g_uploads.load() == 0) upload_locked(g_placeholder.data());
            }
            HRESULT hr = dev->OpenSharedResource(g_shared, __uuidof(ID3D11Texture2D), reinterpret_cast<void **>(&opened));
            if (FAILED(hr)) { opened = nullptr; logf(SCS_LOG_TYPE_error, "ouverture de la texture partagee impossible (0x%08lx)", (unsigned long)hr); }
        }
    } catch (...) {
        opened = nullptr;
    }
    t_inside = false;
    if (!opened) return g_origCreate(dev, desc, init, out);   // repli : image d'attente du mod
    *out = opened;
    const int n = ++g_screens;
    logf(SCS_LOG_TYPE_message, "ecran GPS RoadDeck branche (texture signature %d)", n);
    return S_OK;
}

bool patch_slot(void **slot, void *fn, void **old)
{
    DWORD prot;
    if (!VirtualProtect(slot, sizeof(void *), PAGE_READWRITE, &prot)) return false;
    *old = *slot;
    *slot = fn;
    VirtualProtect(slot, sizeof(void *), prot, &prot);
    return true;
}

// Table virtuelle de ID3D11Device : statique dans d3d11.dll, partagée par tous les périphériques du processus
// (vérifié : les contextes, eux, ont une table propre à chaque objet, d'où le choix de CreateTexture2D).
bool install_hooks()
{
    if (g_slot) return true;
    ID3D11Device *dev = nullptr;
    HRESULT hr = D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &dev, nullptr, nullptr);
    if (FAILED(hr)) hr = D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_WARP, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &dev, nullptr, nullptr);
    if (FAILED(hr) || !dev) { logf(SCS_LOG_TYPE_error, "peripherique D3D11 factice impossible (0x%08lx)", (unsigned long)hr); return false; }
    void **vt = *reinterpret_cast<void ***>(dev);
    void **slot = &vt[5];   // ID3D11Device::CreateTexture2D
    HMODULE owner = nullptr;
    GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, reinterpret_cast<LPCWSTR>(vt), &owner);
    if (owner != GetModuleHandleW(L"d3d11.dll")) logf(SCS_LOG_TYPE_warning, "table virtuelle hors de d3d11.dll (outil tiers ?)");
    bool ok = true;
    if (*slot != reinterpret_cast<void *>(&hk_CreateTexture2D)) {
        g_origCreate = reinterpret_cast<PFN_CreateTexture2D>(*slot);   // enregistré AVANT le patch
        void *old = nullptr;
        ok = patch_slot(slot, reinterpret_cast<void *>(&hk_CreateTexture2D), &old);
        if (ok) g_slot = slot;
        else logf(SCS_LOG_TYPE_error, "patch de la vtable impossible");
    }
    dev->Release();
    return ok && g_slot;
}

// ----------------------------------------------------------------------------------------------- HTTP

struct Http {
    HINTERNET session = nullptr, connect = nullptr;
    std::wstring host, path;
    INTERNET_PORT port = 80;
    bool https = false;

    bool open(const std::wstring &url)
    {
        URL_COMPONENTS uc = {};
        uc.dwStructSize = sizeof uc;
        wchar_t h[256] = {}, p[1024] = {};
        uc.lpszHostName = h; uc.dwHostNameLength = 255;
        uc.lpszUrlPath = p; uc.dwUrlPathLength = 1023;
        if (!WinHttpCrackUrl(url.c_str(), 0, 0, &uc)) return false;
        host = h; path = p; port = uc.nPort; https = uc.nScheme == INTERNET_SCHEME_HTTPS;
        session = WinHttpOpen(L"RoadDeckScreen/" RDS_VERSION, WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
        if (!session) return false;
        WinHttpSetTimeouts(session, 1000, 1000, 1500, 3000);
        connect = WinHttpConnect(session, host.c_str(), port, 0);
        return connect != nullptr;
    }
    void close()
    {
        if (connect) WinHttpCloseHandle(connect);
        if (session) WinHttpCloseHandle(session);
        connect = session = nullptr;
    }
    // GET p (chemin + requête) ; renvoie le code HTTP (0 = erreur réseau). hud : en-tête X-RoadDeck-Hud
    // (1 = HUD du pare-brise affiché, 0 = masqué, -1 = absent : serveur plus ancien)
    int get(const std::wstring &p, std::string &body, int *hud = nullptr)
    {
        body.clear();
        if (hud) *hud = -1;
        HINTERNET req = WinHttpOpenRequest(connect, L"GET", p.c_str(), nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, https ? WINHTTP_FLAG_SECURE : 0);
        if (!req) return 0;
        int code = 0;
        if (WinHttpSendRequest(req, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) && WinHttpReceiveResponse(req, nullptr)) {
            DWORD st = 0, sz = sizeof st;
            WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &st, &sz, WINHTTP_NO_HEADER_INDEX);
            code = int(st);
            if (hud) {
                wchar_t hv[16] = {};
                DWORD hsz = sizeof hv;
                if (WinHttpQueryHeaders(req, WINHTTP_QUERY_CUSTOM, L"X-RoadDeck-Hud", hv, &hsz, WINHTTP_NO_HEADER_INDEX)) *hud = hv[0] == L'0' ? 0 : hv[0] == L'1' ? 1 : -1;
            }
            for (;;) {
                DWORD avail = 0;
                if (!WinHttpQueryDataAvailable(req, &avail) || avail == 0) break;
                if (body.size() + avail > (16u << 20)) { code = 0; break; }   // garde-fou : 16 Mo
                size_t off = body.size();
                body.resize(off + avail);
                DWORD got = 0;
                if (!WinHttpReadData(req, &body[off], avail, &got)) { code = 0; break; }
                body.resize(off + got);
            }
        }
        WinHttpCloseHandle(req);
        return code;
    }
};

// ----------------------------------------------------------------------------------------------- rendu RDS1

std::wstring widen(const char *s, size_t n)
{
    if (!n) return std::wstring();
    int len = MultiByteToWideChar(CP_UTF8, 0, s, int(n), nullptr, 0);
    std::wstring w(len, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s, int(n), &w[0], len);
    return w;
}

struct Renderer {
    ID2D1Factory *d2d = nullptr;
    IDWriteFactory *dw = nullptr;
    IWICImagingFactory *wic = nullptr;
    IWICBitmap *bmp = nullptr;
    ID2D1RenderTarget *rt = nullptr;
    ID2D1SolidColorBrush *brush = nullptr;
    ID2D1StrokeStyle *round = nullptr;
    std::map<std::string, IDWriteTextFormat *> fonts;
    IDWriteFontCollection *collection = nullptr;      // polices intégrées (Inter), sinon police du système
    IDWriteInMemoryFontFileLoader *memLoader = nullptr;
    std::wstring family = L"Segoe UI";
    UINT w = 0, h = 0;

    // Police : Inter intégrée (même police que l'appli, Windows 10 1703 et +), sinon Segoe UI Variable
    // (Windows 11), sinon Segoe UI. Les caractères absents d'Inter passent par le repli de DirectWrite.
    void load_fonts()
    {
#ifdef RDS_INTER
        IDWriteFactory5 *f5 = nullptr;
        if (SUCCEEDED(dw->QueryInterface(__uuidof(IDWriteFactory5), reinterpret_cast<void **>(&f5)))) {
            IDWriteFontSetBuilder1 *sb = nullptr;
            if (SUCCEEDED(f5->CreateInMemoryFontFileLoader(&memLoader)) && SUCCEEDED(f5->RegisterFontFileLoader(memLoader)) &&
                SUCCEEDED(f5->CreateFontSetBuilder(&sb))) {
                int added = 0;
                for (const auto &rf : rds_fonts) {
                    IDWriteFontFile *file = nullptr;
                    if (SUCCEEDED(memLoader->CreateInMemoryFontFileReference(f5, rf.data, rf.size, nullptr, &file))) {
                        if (SUCCEEDED(sb->AddFontFile(file))) added++;
                        file->Release();
                    }
                }
                IDWriteFontSet *set = nullptr;
                IDWriteFontCollection1 *c1 = nullptr;
                UINT32 idx = 0;
                BOOL exists = FALSE;
                if (added && SUCCEEDED(sb->CreateFontSet(&set)) && SUCCEEDED(f5->CreateFontCollectionFromFontSet(set, &c1)) &&
                    SUCCEEDED(c1->FindFamilyName(L"Inter", &idx, &exists)) && exists) {
                    collection = c1;
                    c1 = nullptr;
                    family = L"Inter";
                }
                release(c1);
                release(set);
            }
            release(sb);
            release(f5);
        }
        if (collection) return;
#endif
        IDWriteFontCollection *sys = nullptr;
        if (SUCCEEDED(dw->GetSystemFontCollection(&sys, FALSE))) {
            UINT32 idx = 0;
            BOOL exists = FALSE;
            if (SUCCEEDED(sys->FindFamilyName(L"Segoe UI Variable Text", &idx, &exists)) && exists) family = L"Segoe UI Variable Text";
            sys->Release();
        }
    }

    bool init(UINT W, UINT H)
    {
        w = W; h = H;
        if (FAILED(D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, &d2d))) return false;
        if (FAILED(DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED, __uuidof(IDWriteFactory), reinterpret_cast<IUnknown **>(&dw)))) return false;
        load_fonts();
        if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&wic)))) return false;
        if (FAILED(wic->CreateBitmap(W, H, GUID_WICPixelFormat32bppPBGRA, WICBitmapCacheOnLoad, &bmp))) return false;
        D2D1_RENDER_TARGET_PROPERTIES rp = D2D1::RenderTargetProperties(D2D1_RENDER_TARGET_TYPE_SOFTWARE,
            D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED), 96.f, 96.f);
        if (FAILED(d2d->CreateWicBitmapRenderTarget(bmp, rp, &rt))) return false;
        rt->SetAntialiasMode(D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
        rt->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
        if (FAILED(rt->CreateSolidColorBrush(D2D1::ColorF(1, 1, 1, 1), &brush))) return false;
        D2D1_STROKE_STYLE_PROPERTIES sp = D2D1::StrokeStyleProperties(D2D1_CAP_STYLE_ROUND, D2D1_CAP_STYLE_ROUND, D2D1_CAP_STYLE_ROUND, D2D1_LINE_JOIN_ROUND);
        return SUCCEEDED(d2d->CreateStrokeStyle(sp, nullptr, 0, &round));
    }
    void done()
    {
        for (auto &f : fonts) f.second->Release();
        fonts.clear();
        release(collection);
        if (memLoader && dw) {
            IDWriteFactory5 *f5 = nullptr;
            if (SUCCEEDED(dw->QueryInterface(__uuidof(IDWriteFactory5), reinterpret_cast<void **>(&f5)))) { f5->UnregisterFontFileLoader(memLoader); f5->Release(); }
        }
        release(memLoader);
        release(round); release(brush); release(rt); release(bmp); release(wic); release(dw); release(d2d);
    }

    static D2D1_COLOR_F color(const char *s)
    {
        unsigned long v = strtoul(s, nullptr, 16);
        if (strlen(s) <= 6) v = (v << 8) | 0xff;
        return D2D1::ColorF(((v >> 24) & 255) / 255.f, ((v >> 16) & 255) / 255.f, ((v >> 8) & 255) / 255.f, (v & 255) / 255.f);
    }

    IDWriteTextFormat *font(float size, int weight, char align)
    {
        char key[48];
        snprintf(key, sizeof key, "%.1f|%d|%c", size, weight, align);
        auto it = fonts.find(key);
        if (it != fonts.end()) return it->second;
        IDWriteTextFormat *f = nullptr;
        if (FAILED(dw->CreateTextFormat(family.c_str(), collection, DWRITE_FONT_WEIGHT(std::max(100, std::min(900, weight * 100))),
                DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_STRETCH_NORMAL, size, L"fr-fr", &f))) return nullptr;
        f->SetTextAlignment(align == 'c' ? DWRITE_TEXT_ALIGNMENT_CENTER : align == 'r' ? DWRITE_TEXT_ALIGNMENT_TRAILING : DWRITE_TEXT_ALIGNMENT_LEADING);
        f->SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);
        f->SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);
        IDWriteInlineObject *ellipsis = nullptr;
        if (SUCCEEDED(dw->CreateEllipsisTrimmingSign(f, &ellipsis))) {
            DWRITE_TRIMMING tr = {DWRITE_TRIMMING_GRANULARITY_CHARACTER, 0, 0};
            f->SetTrimming(&tr, ellipsis);
            ellipsis->Release();
        }
        if (fonts.size() > 64) { for (auto &x : fonts) x.second->Release(); fonts.clear(); }
        fonts[key] = f;
        return f;
    }

    ID2D1PathGeometry *path(const std::vector<float> &pts, bool closed)
    {
        ID2D1PathGeometry *g = nullptr;
        if (pts.size() < 4 || FAILED(d2d->CreatePathGeometry(&g))) return nullptr;
        ID2D1GeometrySink *sink = nullptr;
        if (FAILED(g->Open(&sink))) { g->Release(); return nullptr; }
        sink->BeginFigure(D2D1::Point2F(pts[0], pts[1]), closed ? D2D1_FIGURE_BEGIN_FILLED : D2D1_FIGURE_BEGIN_HOLLOW);
        for (size_t i = 2; i + 1 < pts.size(); i += 2) sink->AddLine(D2D1::Point2F(pts[i], pts[i + 1]));
        sink->EndFigure(closed ? D2D1_FIGURE_END_CLOSED : D2D1_FIGURE_END_OPEN);
        sink->Close();
        sink->Release();
        return g;
    }

    // Dessine une liste RDS1 ; renvoie le nombre de commandes ou -1 si l'en-tête est invalide
    int draw(const std::string &scene)
    {
        if (scene.compare(0, 5, "RDS1 ") != 0) return -1;
        // l'image est calculée pour la taille demandée ; si l'en-tête annonce autre chose, on met à l'échelle
        float sw = float(w), sh = float(h);
        sscanf_s(scene.c_str() + 5, "%f %f", &sw, &sh);
        rt->BeginDraw();
        rt->SetTransform(D2D1::Matrix3x2F::Scale(sw > 0 ? w / sw : 1.f, sh > 0 ? h / sh : 1.f));
        rt->Clear(D2D1::ColorF(0.08f, 0.09f, 0.11f, 1.f));
        int count = 0;
        std::vector<float> pts;
        size_t pos = scene.find('\n');
        while (pos != std::string::npos && pos + 1 < scene.size()) {
            size_t start = pos + 1;
            size_t end = scene.find('\n', start);
            if (end == std::string::npos) end = scene.size();
            pos = end;
            if (end - start < 1) continue;
            const char *line = scene.c_str() + start;
            const char cmd = line[0];
            if (cmd == 'E') break;
            // découpe en jetons (sauf le texte final de T)
            const char *p = line + 1;
            auto tok = [&](char *out, size_t cap) -> bool {
                while (p < scene.c_str() + end && *p == ' ') p++;
                size_t n = 0;
                while (p < scene.c_str() + end && *p != ' ' && n + 1 < cap) out[n++] = *p++;
                out[n] = 0;
                return n > 0;
            };
            auto num = [&]() -> float { char b[32]; return tok(b, sizeof b) ? float(atof(b)) : 0.f; };
            char col[16];
            if (!tok(col, sizeof col)) continue;
            brush->SetColor(color(col));
            count++;
            switch (cmd) {
            case 'F': {
                D2D1_COLOR_F c = color(col);
                rt->Clear(c);
                break;
            }
            case 'P': case 'L': {
                float width = cmd == 'L' ? num() : 0.f;
                int n = int(num());
                if (n < 2 || n > 200000) break;
                pts.resize(size_t(n) * 2);
                for (int i = 0; i < n * 2; i++) pts[i] = num();
                ID2D1PathGeometry *g = path(pts, cmd == 'P');
                if (!g) break;
                if (cmd == 'P') rt->FillGeometry(g, brush);
                else rt->DrawGeometry(g, brush, width, round);
                g->Release();
                break;
            }
            case 'C': {
                float x = num(), y = num(), r = num();
                rt->FillEllipse(D2D1::Ellipse(D2D1::Point2F(x, y), r, r), brush);
                break;
            }
            case 'O': {
                float wd = num(), x = num(), y = num(), r = num();
                rt->DrawEllipse(D2D1::Ellipse(D2D1::Point2F(x, y), r, r), brush, wd);
                break;
            }
            case 'R': {
                float x = num(), y = num(), ww = num(), hh = num(), r = num();
                rt->FillRoundedRectangle(D2D1::RoundedRect(D2D1::RectF(x, y, x + ww, y + hh), r, r), brush);
                break;
            }
            case 'T': {
                float size = num();
                int weight = int(num());
                char al[4];
                tok(al, sizeof al);
                float x = num(), y = num(), ww = num(), hh = num();
                if (p < scene.c_str() + end && *p == ' ') p++;
                std::wstring text = widen(p, size_t(scene.c_str() + end - p));
                while (!text.empty() && (text.back() == L'\r' || text.back() == L' ')) text.pop_back();
                IDWriteTextFormat *f = size > 1 ? font(size, weight, al[0]) : nullptr;
                if (f && !text.empty())
                    rt->DrawText(text.c_str(), UINT32(text.size()), f, D2D1::RectF(x, y, x + ww, y + hh), brush,
                                 D2D1_DRAW_TEXT_OPTIONS_CLIP, DWRITE_MEASURING_MODE_NATURAL);
                break;
            }
            default:
                count--;
            }
        }
        HRESULT hr = rt->EndDraw();
        if (hr == D2DERR_RECREATE_TARGET) return -1;
        return count;
    }

    // Copie l'image dans dst (BGRA, ou RGBA si rgba)
    bool copy_to(std::vector<uint8_t> &dst, bool rgba)
    {
        WICRect r = {0, 0, int(w), int(h)};
        IWICBitmapLock *lock = nullptr;
        if (FAILED(bmp->Lock(&r, WICBitmapLockRead, &lock))) return false;
        UINT stride = 0, size = 0;
        BYTE *data = nullptr;
        lock->GetStride(&stride);
        lock->GetDataPointer(&size, &data);
        dst.resize(size_t(w) * h * 4);
        for (UINT y = 0; y < h; y++) {
            const uint8_t *s = data + size_t(y) * stride;
            uint8_t *d = dst.data() + size_t(y) * w * 4;
            if (!rgba) memcpy(d, s, size_t(w) * 4);
            else for (UINT x = 0; x < w; x++) { d[4 * x] = s[4 * x + 2]; d[4 * x + 1] = s[4 * x + 1]; d[4 * x + 2] = s[4 * x]; d[4 * x + 3] = s[4 * x + 3]; }
        }
        lock->Release();
        return true;
    }

    bool save_png(const wchar_t *file)
    {
        IWICStream *st = nullptr;
        IWICBitmapEncoder *enc = nullptr;
        IWICBitmapFrameEncode *fr = nullptr;
        bool ok = SUCCEEDED(wic->CreateStream(&st)) && SUCCEEDED(st->InitializeFromFilename(file, GENERIC_WRITE)) &&
                  SUCCEEDED(wic->CreateEncoder(GUID_ContainerFormatPng, nullptr, &enc)) && SUCCEEDED(enc->Initialize(st, WICBitmapEncoderNoCache)) &&
                  SUCCEEDED(enc->CreateNewFrame(&fr, nullptr)) && SUCCEEDED(fr->Initialize(nullptr)) &&
                  SUCCEEDED(fr->WriteSource(bmp, nullptr)) && SUCCEEDED(fr->Commit()) && SUCCEEDED(enc->Commit());
        release(fr); release(enc); release(st);
        return ok;
    }
};

// Écran affiché quand le serveur RoadDeck ne répond pas (même format que le serveur)
std::string offline_scene(UINT W, UINT H, const std::wstring &url, int code)
{
    char host[512] = {};
    WideCharToMultiByte(CP_UTF8, 0, url.c_str(), -1, host, sizeof host - 1, nullptr, nullptr);
    const float x0 = W * 0.25f, ww = W * 0.5f, k = W / 1024.f;
    char buf[2048];
    snprintf(buf, sizeof buf,
             "RDS1 %u %u 0\nF 15171bff\n"
             "R 0e1218ff %.1f %.1f %.1f %.1f %.1f\n"
             "T ff8a1eff %.1f 8 c %.1f %.1f %.1f %.1f RoadDeck\n"
             "T ffffffff %.1f 6 c %.1f %.1f %.1f %.1f Serveur RoadDeck injoignable\n"
             "T b8c0ccff %.1f 5 c %.1f %.1f %.1f %.1f Lancez RoadDeck sur ce PC (start.bat)\n"
             "T 8b949eff %.1f 5 c %.1f %.1f %.1f %.1f %s%s\nE\n",
             W, H,
             x0 + 8 * k, H * 0.30f, ww - 16 * k, H * 0.40f, 18 * k,
             52 * k, x0, H * 0.33f, ww, 70 * k,
             28 * k, x0, H * 0.43f, ww, 44 * k,
             22 * k, x0, H * 0.50f, ww, 40 * k,
             17 * k, x0, H * 0.58f, ww, 34 * k, host, code > 0 ? " (erreur HTTP)" : "");
    return buf;
}

// ----------------------------------------------------------------------------------------------- fil de travail

std::thread g_worker;
std::atomic<bool> g_running{false};
std::mutex g_wakeMutex;
std::condition_variable g_wake;

void worker_main()
{
    t_inside = true;   // Direct2D (rendu logiciel) crée ses propres textures : jamais interceptées
    HRESULT hrCo = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    Renderer r;
    if (!r.init(SIG_W, SIG_H)) {
        logf(SCS_LOG_TYPE_error, "Direct2D/DirectWrite indisponible : ecran desactive");
        r.done();
        if (SUCCEEDED(hrCo)) CoUninitialize();
        return;
    }
    logf(SCS_LOG_TYPE_message, "police : %ls, zoom %d %%, grande lisibilite %s", r.family.c_str(), g_cfg.zoom, g_cfg.lisible ? "oui" : "non");
    Http http;
    const bool netOk = http.open(g_cfg.url);
    if (!netOk) logf(SCS_LOG_TYPE_error, "adresse du serveur invalide");
    wchar_t q[96];
    swprintf_s(q, L"?w=%u&h=%u&zoom=%.2f&lisible=%d", SIG_W, SIG_H, std::max(50, std::min(250, g_cfg.zoom)) / 100.0, g_cfg.lisible ? 1 : 0);
    const std::wstring scenePath = http.path + q;
    // état du HUD seul : …/scene.txt -> …/hud.txt (même dossier)
    const size_t slash = http.path.find_last_of(L'/');
    const std::wstring hudPath = (slash == std::wstring::npos ? std::wstring(L"/") : http.path.substr(0, slash + 1)) + L"hud.txt";
    std::string body;
    std::vector<uint8_t> buf;
    int lastState = -1;   // 0 = hors ligne, 1 = en ligne
    int hudFails = 0;     // échecs successifs du serveur (au 2e : HUD réaffiché, comportement sans RoadDeck)
    uint64_t lastOffline = 0, frames = 0;
    const int fps = std::max(1, std::min(30, g_cfg.fps));
    // État du HUD du pare-brise d'après la dernière réponse du serveur, écrit dans le masque s'il a changé
    auto hud_state = [&](int code, int hud) {
        if (code == 200) { hudFails = 0; g_hudShown = hud != 0; }       // en-tête absent (ancien serveur) : affiché
        else if (++hudFails >= 2) g_hudShown = true;
        if (g_masks.load()) { std::lock_guard<std::mutex> lock(g_gpu); apply_mask_locked(); }
    };
    while (g_running) {
        const auto t0 = std::chrono::steady_clock::now();
        const uint64_t now = GetTickCount64();
        // Aucun écran GPS chargé (menus, camion sans écran) : rien à dessiner ; HUD du pare-brise seul : son état
        if (g_screens.load() == 0) {
            auto period = std::chrono::milliseconds(250);
            if (g_masks.load() && netOk) {
                int hud = -1;
                const int code = http.get(hudPath, body, &hud);
                hud_state(code, hud);
                period = std::chrono::milliseconds(code == 200 ? 300 : 2000);
            }
            std::unique_lock<std::mutex> lk(g_wakeMutex);
            g_wake.wait_until(lk, t0 + period, [] { return !g_running; });
            continue;
        }
        int hud = -1;
        const int code = netOk ? http.get(scenePath, body, &hud) : 0;
        hud_state(code, hud);
        bool drawn = false;
        if (code == 200) {
            const int n = r.draw(body);
            drawn = n >= 0;
            if (lastState != 1) { logf(SCS_LOG_TYPE_message, "serveur RoadDeck joint : %d commandes de dessin", n); lastState = 1; }
        }
        if (!drawn) {
            if (lastState != 0) {
                logf(SCS_LOG_TYPE_warning, "serveur RoadDeck injoignable (HTTP %d) : ecran hors ligne affiche", code);
                lastState = 0;
            }
            if (now - lastOffline > 5000 || frames == 0) { r.draw(offline_scene(SIG_W, SIG_H, g_cfg.url, code)); lastOffline = now; drawn = true; }
        }
        if (drawn) {
            std::lock_guard<std::mutex> lock(g_gpu);
            if (g_ourTex && r.copy_to(buf, is_rgba(g_ourFmt))) { upload_locked(buf.data()); frames++; }
        }
        // cadence : fps réglé en conduite, 2 images/s en pause, 1 essai toutes les 2 s hors ligne
        const auto period = code != 200 ? std::chrono::milliseconds(2000) : std::chrono::milliseconds(g_paused ? 500 : 1000 / fps);
        std::unique_lock<std::mutex> lk(g_wakeMutex);
        g_wake.wait_until(lk, t0 + period, [] { return !g_running; });
    }
    http.close();
    r.done();
    if (SUCCEEDED(hrCo)) CoUninitialize();
}

HMODULE g_self = nullptr;

void load_config()
{
    wchar_t dll[MAX_PATH] = {};
    GetModuleFileNameW(g_self, dll, MAX_PATH);
    std::wstring ini = dll;
    ini = ini.substr(0, ini.find_last_of(L"\\/") + 1) + L"roaddeck_screen.ini";
    wchar_t v[1024];
    GetPrivateProfileStringW(L"screen", L"url", g_cfg.url.c_str(), v, 1024, ini.c_str());
    g_cfg.url = v;
    g_cfg.fps = GetPrivateProfileIntW(L"screen", L"fps", g_cfg.fps, ini.c_str());
    g_cfg.enabled = GetPrivateProfileIntW(L"screen", L"enabled", 1, ini.c_str()) != 0;
    g_cfg.zoom = GetPrivateProfileIntW(L"screen", L"zoom", 100, ini.c_str());
    g_cfg.lisible = GetPrivateProfileIntW(L"screen", L"lisible", 1, ini.c_str()) != 0;
    PWSTR local = nullptr;
    if (g_logPath.empty() && SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &local))) {
        std::wstring dir = std::wstring(local) + L"\\RoadDeck";
        CreateDirectoryW(dir.c_str(), nullptr);
        g_logPath = dir + L"\\roaddeck_screen.log";
    }
    if (local) CoTaskMemFree(local);
}

void start_worker()
{
    if (g_running.exchange(true)) return;
    g_worker = std::thread(worker_main);
}

bool start(const char *game)
{
    // module épinglé : le jeu décharge les plugins au changement de profil, l'entrée de vtable doit rester valide
    HMODULE pinned = nullptr;
    GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_PIN, reinterpret_cast<LPCWSTR>(&hk_CreateTexture2D), &pinned);
    load_config();
    char u[512] = {};
    WideCharToMultiByte(CP_UTF8, 0, g_cfg.url.c_str(), -1, u, sizeof u - 1, nullptr, nullptr);
    logf(SCS_LOG_TYPE_message, "version " RDS_VERSION " (%s) : serveur %s, %d images/s, ecran %ux%u", game ? game : "?", u, g_cfg.fps, SIG_W, SIG_H);
    if (!g_cfg.enabled) { logf(SCS_LOG_TYPE_message, "desactive par roaddeck_screen.ini (enabled=0)"); return false; }
    if (!GetModuleHandleW(L"d3d11.dll")) {
        logf(SCS_LOG_TYPE_warning, "le jeu n'utilise pas Direct3D 11 (OpenGL ?) : ecran RoadDeck inactif");
        return false;
    }
    if (!install_hooks()) { logf(SCS_LOG_TYPE_error, "hook D3D11 impossible : ecran RoadDeck inactif"); return false; }
    g_enabled = true;
    if (g_screens.load()) logf(SCS_LOG_TYPE_message, "hook D3D11 actif ; ecran GPS deja branche (%d texture(s))", g_screens.load());
    else logf(SCS_LOG_TYPE_message, "hook D3D11 pose ; en attente de l'ecran GPS (mod RoadDeck Screen actif ?)");
    start_worker();
    return true;
}

void stop()
{
    // Le hook reste en place mais n'agit plus ; la texture partagée reste valide pour le jeu (rechargement du
    // plugin au changement de profil : le fil reprend sur la même texture au prochain scs_telemetry_init).
    g_enabled = false;
    if (g_running.exchange(false)) {
        g_wake.notify_all();
        if (g_worker.joinable()) g_worker.join();
    }
    logf(SCS_LOG_TYPE_message, "arret : %d ecran(s) branche(s), %d masque(s) du HUD, %llu images envoyees", g_screens.load(), g_masks.load(), (unsigned long long)g_uploads.load());
}

SCSAPI_VOID ev_frame_end(const scs_event_t, const void *const, const scs_context_t) { flush_log(); }
SCSAPI_VOID ev_pause(const scs_event_t event, const void *const, const scs_context_t)
{
    g_paused = event == SCS_TELEMETRY_EVENT_paused;
    g_wake.notify_all();
}

}  // namespace

// ----------------------------------------------------------------------------------------------- API du SDK

SCSAPI_RESULT scs_telemetry_init(const scs_u32_t version, const scs_telemetry_init_params_t *const params)
{
    if (version != SCS_TELEMETRY_VERSION_1_01) return SCS_RESULT_unsupported;
    try {
        const auto *p = static_cast<const scs_telemetry_init_params_v101_t *>(params);
        g_scsLog = p->common.log;
        p->register_for_event(SCS_TELEMETRY_EVENT_frame_end, ev_frame_end, nullptr);
        p->register_for_event(SCS_TELEMETRY_EVENT_paused, ev_pause, nullptr);
        p->register_for_event(SCS_TELEMETRY_EVENT_started, ev_pause, nullptr);
        start(p->common.game_id);
        flush_log();
    } catch (...) {
        // jamais d'exception vers le jeu : plugin chargé mais inactif
    }
    return SCS_RESULT_ok;
}

SCSAPI_VOID scs_telemetry_shutdown(void)
{
    try { stop(); } catch (...) {}
    flush_log();
    g_scsLog = nullptr;
}

// Points d'entrée de test (hors jeu) : voir mod-screen/plugin/test/hooktest.cpp
extern "C" __declspec(dllexport) int rds_test_start(const wchar_t *url, int fps)
{
    load_config();
    if (url && *url) g_cfg.url = url;
    if (fps > 0) g_cfg.fps = fps;
    if (!install_hooks()) return 0;
    g_enabled = true;
    g_paused = false;
    start_worker();
    return 1;
}

extern "C" __declspec(dllexport) void rds_test_stop(unsigned long long *uploads, int *screens)
{
    stop();
    if (uploads) *uploads = g_uploads.load();
    if (screens) *screens = g_screens.load();
}

extern "C" __declspec(dllexport) unsigned long long rds_test_uploads() { return g_uploads.load(); }

// Rendu d'une scène RDS1 (fichier) en PNG, avec le moteur de rendu de la DLL : aperçus sans le jeu
extern "C" __declspec(dllexport) int rds_render_file(const wchar_t *sceneFile, const wchar_t *pngOut, unsigned w, unsigned h)
{
    std::string s;
    FILE *f = nullptr;
    if (sceneFile && *sceneFile && _wfopen_s(&f, sceneFile, L"rb") == 0 && f) {
        char b[65536];
        size_t n;
        while ((n = fread(b, 1, sizeof b, f)) > 0) s.append(b, n);
        fclose(f);
    }
    if (s.compare(0, 4, "RDS1") != 0) s = offline_scene(w, h, L"http://127.0.0.1:8080/ingame/scene.txt", 0);
    t_inside = true;
    HRESULT co = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    Renderer r;
    int res = -3;
    if (r.init(w, h)) {
        res = r.draw(s);
        if (!r.save_png(pngOut)) res = -4;
    }
    r.done();
    if (SUCCEEDED(co)) CoUninitialize();
    return res;
}

// Temps moyen (microsecondes) de dessin d'une scène RDS1 (fichier) + copie des pixels, comme sur le fil de travail
extern "C" __declspec(dllexport) double rds_bench_file(const wchar_t *sceneFile, unsigned w, unsigned h, int n)
{
    std::string s;
    FILE *f = nullptr;
    if (!sceneFile || _wfopen_s(&f, sceneFile, L"rb") != 0 || !f) return -1;
    char b[65536];
    size_t k;
    while ((k = fread(b, 1, sizeof b, f)) > 0) s.append(b, k);
    fclose(f);
    t_inside = true;
    HRESULT co = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    Renderer r;
    double us = -1;
    if (r.init(w, h)) {
        std::vector<uint8_t> px;
        r.draw(s);   // premier dessin : polices et pinceaux créés
        auto t0 = std::chrono::steady_clock::now();
        for (int i = 0; i < n; i++) { r.draw(s); r.copy_to(px, false); }
        us = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - t0).count() / std::max(1, n);
    }
    r.done();
    if (SUCCEEDED(co)) CoUninitialize();
    return us;
}

BOOL APIENTRY DllMain(HMODULE module, DWORD reason, LPVOID)
{
    if (reason == DLL_PROCESS_ATTACH) {
        g_self = module;
        DisableThreadLibraryCalls(module);
    }
    return TRUE;
}
