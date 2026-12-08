// RoadDeck - lancement automatique de RoadDeck quand le jeu charge le plugin de telemetrie.
//
// Le plugin ne lance jamais rien sur le thread du jeu : roaddeck_telemetry.cpp appelle rdlaunch::run() dans un
// thread a part, qui garde une reference sur la DLL (rien ne casse si le jeu decharge le plugin entre-temps).
//
// Reglages (ecrits par l'installeur et par le lanceur RoadDeck.exe, jamais de chemin code en dur) :
//   HKCU\Software\RoadDeck
//     LaunchCommand   REG_SZ / REG_EXPAND_SZ  ligne de commande a lancer, ex. "<dossier>\RoadDeck.exe" --tray
//     LaunchWithGame  REG_DWORD               0 = lancement automatique desactive (absent = active)
//     Port            REG_DWORD               port HTTP du serveur RoadDeck (absent = 8080)
//   Variables d'environnement du jeu (tests, ou pour couper sans toucher au registre) :
//     ROADDECK_AUTOLAUNCH=0, ROADDECK_AUTOLAUNCH_CMD=<commande>, ROADDECK_AUTOLAUNCH_PORT=<port>
//
// Jamais deux instances :
//   1. le verrou du lanceur (mutex "Local\RoadDeck.Launcher.<port>") existe : RoadDeck.exe tourne deja, rien a faire
//      (meme si l'utilisateur y a arrete le serveur : on respecte son choix) ;
//   2. le port local repond (serveur lance par start.bat, start-hidden.vbs...) : rien a faire ;
//   3. verrou propre au plugin ("Local\RoadDeck.AutoLaunch.<port>", garde jusqu'a la fin du jeu) : une seule
//      tentative par session du jeu, meme apres "sdk reload" ou avec deux jeux SCS ouverts ;
//   4. RoadDeck.exe a lui-meme un verrou d'instance unique par port (launcher/Program.cs).
#pragma once

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <cstdio>
#include <cwchar>
#include <string>

#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "advapi32.lib")

namespace rdlaunch {

const unsigned short kDefaultPort = 8080;
const wchar_t *const kRegKey = L"Software\\RoadDeck";

struct Config {
    bool enabled = true;          // LaunchWithGame (absent = 1)
    std::wstring command;         // LaunchCommand (vide = non configure)
    unsigned short port = kDefaultPort;
};

enum class Decision {
    Disabled,         // option desactivee
    NotConfigured,    // aucune commande enregistree (RoadDeck pas installe, ou jamais lance)
    AlreadyRunning,   // lanceur ou serveur deja la, ou tentative deja faite pendant cette session du jeu
    Launch,           // RoadDeck a lancer
};

// Decision pure (testee par plugin/test/autolaunch_test.cpp). Les sondes sont passees comme fonctions pour ne
// faire que les verifications utiles, dans l'ordre : reglage, commande, lanceur, port.
template <class LauncherProbe, class PortProbe>
Decision decide(const Config &c, LauncherProbe launcherRunning, PortProbe portAnswers)
{
    if (!c.enabled) return Decision::Disabled;
    if (c.command.empty()) return Decision::NotConfigured;
    if (launcherRunning()) return Decision::AlreadyRunning;
    if (portAnswers()) return Decision::AlreadyRunning;
    return Decision::Launch;
}

inline const char *decision_text(Decision d)
{
    switch (d) {
    case Decision::Disabled: return "lancement automatique desactive";
    case Decision::NotConfigured: return "lancement automatique non configure (installez RoadDeck ou lancez RoadDeck.exe une fois)";
    case Decision::AlreadyRunning: return "RoadDeck tourne deja";
    case Decision::Launch: return "lancement de RoadDeck";
    }
    return "?";
}

// Dossier du programme lance : premier element de la ligne de commande (entre guillemets ou jusqu'a l'espace),
// s'il contient un dossier. Vide sinon (ex. "wscript.exe ...").
inline std::wstring program_dir(const std::wstring &cmd)
{
    size_t i = 0;
    while (i < cmd.size() && iswspace(cmd[i])) i++;
    std::wstring prog;
    if (i < cmd.size() && cmd[i] == L'"') {
        size_t end = cmd.find(L'"', i + 1);
        prog = cmd.substr(i + 1, end == std::wstring::npos ? std::wstring::npos : end - i - 1);
    } else {
        size_t end = i;
        while (end < cmd.size() && !iswspace(cmd[end])) end++;
        prog = cmd.substr(i, end - i);
    }
    size_t slash = prog.find_last_of(L"\\/");
    if (slash == std::wstring::npos || slash == 0) return L"";
    return prog.substr(0, slash);
}

inline unsigned short parse_port(const std::wstring &s, unsigned short fallback)
{
    if (s.empty()) return fallback;
    wchar_t *end = nullptr;
    long v = wcstol(s.c_str(), &end, 10);
    if (!end || *end != 0 || v <= 0 || v > 65535) return fallback;
    return static_cast<unsigned short>(v);
}

inline std::wstring env(const wchar_t *name)
{
    wchar_t buf[2048];
    DWORD n = GetEnvironmentVariableW(name, buf, 2048);
    if (n == 0 || n >= 2048) return L"";
    return std::wstring(buf, n);
}

// Lecture du registre (HKCU) puis des variables d'environnement, qui l'emportent
inline Config read_config()
{
    Config c;
    HKEY key = nullptr;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, kRegKey, 0, KEY_READ, &key) == ERROR_SUCCESS) {
        DWORD v = 0, size = sizeof(v);
        if (RegGetValueW(key, nullptr, L"LaunchWithGame", RRF_RT_REG_DWORD, nullptr, &v, &size) == ERROR_SUCCESS) c.enabled = v != 0;
        size = sizeof(v);
        if (RegGetValueW(key, nullptr, L"Port", RRF_RT_REG_DWORD, nullptr, &v, &size) == ERROR_SUCCESS && v > 0 && v <= 65535)
            c.port = static_cast<unsigned short>(v);
        DWORD bytes = 0;
        // REG_EXPAND_SZ : %LOCALAPPDATA% etc. developpes par RegGetValueW
        if (RegGetValueW(key, nullptr, L"LaunchCommand", RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ, nullptr, nullptr, &bytes) == ERROR_SUCCESS && bytes > sizeof(wchar_t) && bytes < 64 * 1024) {
            std::wstring s(bytes / sizeof(wchar_t), L'\0');
            if (RegGetValueW(key, nullptr, L"LaunchCommand", RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ, nullptr, &s[0], &bytes) == ERROR_SUCCESS) {
                s.resize(wcslen(s.c_str()));
                c.command = s;
            }
        }
        RegCloseKey(key);
    }
    const std::wstring on = env(L"ROADDECK_AUTOLAUNCH");
    if (on == L"0") c.enabled = false;
    const std::wstring cmd = env(L"ROADDECK_AUTOLAUNCH_CMD");
    if (!cmd.empty()) c.command = cmd;
    c.port = parse_port(env(L"ROADDECK_AUTOLAUNCH_PORT"), c.port);
    return c;
}

inline std::wstring launcher_mutex_name(unsigned short port) { return L"Local\\RoadDeck.Launcher." + std::to_wstring(port); }
inline std::wstring own_mutex_name(unsigned short port) { return L"Local\\RoadDeck.AutoLaunch." + std::to_wstring(port); }

// Verrou d'instance du lanceur RoadDeck.exe (launcher/Program.cs)
inline bool launcher_running(unsigned short port)
{
    HANDLE h = OpenMutexW(SYNCHRONIZE, FALSE, launcher_mutex_name(port).c_str());
    if (h) { CloseHandle(h); return true; }
    return GetLastError() == ERROR_ACCESS_DENIED; // existe, mais cree avec d'autres droits
}

// Le port local accepte-t-il une connexion TCP ? (connexion non bloquante, delai court)
inline bool port_answers(unsigned short port, int timeoutMs = 400)
{
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return false;
    bool ok = false;
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s != INVALID_SOCKET) {
        u_long nb = 1;
        ioctlsocket(s, FIONBIO, &nb);
        sockaddr_in a{};
        a.sin_family = AF_INET;
        a.sin_port = htons(port);
        inet_pton(AF_INET, "127.0.0.1", &a.sin_addr);
        int r = connect(s, reinterpret_cast<sockaddr *>(&a), sizeof(a));
        if (r == 0) ok = true;
        else if (WSAGetLastError() == WSAEWOULDBLOCK) {
            fd_set w, e;
            FD_ZERO(&w); FD_ZERO(&e);
            FD_SET(s, &w); FD_SET(s, &e);
            timeval tv{timeoutMs / 1000, (timeoutMs % 1000) * 1000};
            if (select(0, nullptr, &w, &e, &tv) > 0 && FD_ISSET(s, &w) && !FD_ISSET(s, &e)) ok = true;
        }
        closesocket(s);
    }
    WSACleanup();
    return ok;
}

// Lance la commande en processus detache, sans console ; hors du "job" du jeu si celui-ci le permet
inline bool launch(const std::wstring &command, DWORD &error)
{
    std::wstring cmd = command; // CreateProcessW peut modifier la chaine
    std::wstring dir = program_dir(command);
    STARTUPINFOW si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi{};
    const DWORD base = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_UNICODE_ENVIRONMENT;
    BOOL ok = CreateProcessW(nullptr, &cmd[0], nullptr, nullptr, FALSE, base | CREATE_BREAKAWAY_FROM_JOB, nullptr,
                             dir.empty() ? nullptr : dir.c_str(), &si, &pi);
    if (!ok && GetLastError() == ERROR_ACCESS_DENIED) {
        // le jeu est dans un job qui interdit d'en sortir : lancement dans le job
        cmd = command;
        ok = CreateProcessW(nullptr, &cmd[0], nullptr, nullptr, FALSE, base, nullptr, dir.empty() ? nullptr : dir.c_str(), &si, &pi);
    }
    if (!ok) { error = GetLastError(); return false; }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    error = 0;
    return true;
}

// Journal : %LOCALAPPDATA%\RoadDeck\autolaunch.log (une ligne par lancement du jeu, remis a zero au-dela de 64 Ko)
inline void log_file(const char *msg)
{
    const std::wstring base = env(L"LOCALAPPDATA");
    if (base.empty()) return;
    const std::wstring dir = base + L"\\RoadDeck";
    CreateDirectoryW(dir.c_str(), nullptr);
    const std::wstring file = dir + L"\\autolaunch.log";
    WIN32_FILE_ATTRIBUTE_DATA fa{};
    const bool big = GetFileAttributesExW(file.c_str(), GetFileExInfoStandard, &fa) && (fa.nFileSizeHigh || fa.nFileSizeLow > 64 * 1024);
    FILE *f = nullptr;
    if (_wfopen_s(&f, file.c_str(), big ? L"w" : L"a") != 0 || !f) return;
    SYSTEMTIME t;
    GetLocalTime(&t);
    std::fprintf(f, "%04u-%02u-%02u %02u:%02u:%02u %s\n", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, msg);
    std::fclose(f);
}

// Sequence complete (thread a part). Ecrit le resultat dans `out` (texte court pour le journal du jeu).
inline Decision run(char *out, size_t outSize)
{
    Config c = read_config();
    HANDLE own = nullptr;
    Decision d = decide(
        c,
        [&] {
            if (launcher_running(c.port)) return true;
            // une seule tentative par session du jeu : verrou garde jusqu'a la fin du processus (handle jamais ferme)
            own = CreateMutexW(nullptr, FALSE, own_mutex_name(c.port).c_str());
            if (own && GetLastError() == ERROR_ALREADY_EXISTS) { CloseHandle(own); own = nullptr; return true; }
            return false;
        },
        [&] { return port_answers(c.port); });
    char msg[512];
    if (d == Decision::Launch) {
        DWORD err = 0;
        if (launch(c.command, err)) std::snprintf(msg, sizeof(msg), "[RoadDeck] %s (port %u)", decision_text(d), static_cast<unsigned>(c.port));
        else std::snprintf(msg, sizeof(msg), "[RoadDeck] lancement de RoadDeck impossible (erreur Windows %lu) : verifiez LaunchCommand dans HKCU\\Software\\RoadDeck", static_cast<unsigned long>(err));
    } else {
        std::snprintf(msg, sizeof(msg), "[RoadDeck] %s (port %u)", decision_text(d), static_cast<unsigned>(c.port));
    }
    (void)own; // volontairement garde ouvert
    log_file(msg + 11); // sans le prefixe "[RoadDeck]"
    if (out && outSize) { std::snprintf(out, outSize, "%s", msg); }
    return d;
}

} // namespace rdlaunch
