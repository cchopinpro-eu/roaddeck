// Tests du lancement automatique de RoadDeck par le plugin (plugin/autolaunch.h) :
//   plugin\test\autolaunch_test.bat   (compile puis lance ce test)
// - decision pure (reglage, commande, lanceur, port) et ordre des verifications ;
// - lecture de la ligne de commande et du port ;
// - sequence complete avec une vraie commande (cmd.exe ecrit un fichier temoin), un vrai port occupe et un vrai
//   verrou de lanceur. Le registre n'est pas modifie : la commande et le port passent par les variables
//   ROADDECK_AUTOLAUNCH_CMD / ROADDECK_AUTOLAUNCH_PORT, le journal va dans un dossier temporaire.
#include "../autolaunch.h"

#include <cstdio>
#include <cstring>
#include <string>

static int g_fail = 0, g_ok = 0;
#define CHECK(cond, what)                                                       \
    do {                                                                        \
        if (cond) { g_ok++; }                                                   \
        else { g_fail++; std::printf("ECHEC : %s (ligne %d)\n", what, __LINE__); } \
    } while (0)

using rdlaunch::Config;
using rdlaunch::Decision;

static bool exists(const std::wstring &f) { return GetFileAttributesW(f.c_str()) != INVALID_FILE_ATTRIBUTES; }

static bool wait_file(const std::wstring &f, int ms)
{
    for (int i = 0; i < ms / 50; i++) { if (exists(f)) return true; Sleep(50); }
    return exists(f);
}

// port libre choisi par le systeme
static unsigned short free_port()
{
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    sockaddr_in a{}; a.sin_family = AF_INET; inet_pton(AF_INET, "127.0.0.1", &a.sin_addr);
    bind(s, reinterpret_cast<sockaddr *>(&a), sizeof(a));
    int n = sizeof(a); getsockname(s, reinterpret_cast<sockaddr *>(&a), &n);
    closesocket(s);
    return ntohs(a.sin_port);
}

int main()
{
    WSADATA wsa; WSAStartup(MAKEWORD(2, 2), &wsa);

    // ---- decision pure
    Config c; c.command = L"\"C:\\RoadDeck\\RoadDeck.exe\" --tray";
    int portCalls = 0;
    auto no = [] { return false; };
    auto yes = [] { return true; };
    auto portNo = [&] { portCalls++; return false; };
    CHECK(rdlaunch::decide(c, no, no) == Decision::Launch, "rien ne tourne : lancement");
    CHECK(rdlaunch::decide(c, yes, portNo) == Decision::AlreadyRunning && portCalls == 0, "lanceur deja la : pas de sonde du port");
    CHECK(rdlaunch::decide(c, no, yes) == Decision::AlreadyRunning, "port qui repond : deja lance");
    Config off = c; off.enabled = false;
    CHECK(rdlaunch::decide(off, no, no) == Decision::Disabled, "option desactivee");
    Config none; none.command = L"";
    CHECK(rdlaunch::decide(none, no, no) == Decision::NotConfigured, "pas de commande");

    // ---- ligne de commande, port
    CHECK(rdlaunch::program_dir(L"\"C:\\Program Files\\RoadDeck\\RoadDeck.exe\" --tray") == L"C:\\Program Files\\RoadDeck", "dossier entre guillemets");
    CHECK(rdlaunch::program_dir(L"C:\\RD\\RoadDeck.exe --tray") == L"C:\\RD", "dossier sans guillemets");
    CHECK(rdlaunch::program_dir(L"wscript.exe \"C:\\RD\\start-hidden.vbs\"") == L"", "programme du PATH : pas de dossier");
    CHECK(rdlaunch::parse_port(L"18090", 8080) == 18090, "port lu");
    CHECK(rdlaunch::parse_port(L"", 8080) == 8080 && rdlaunch::parse_port(L"abc", 8080) == 8080 && rdlaunch::parse_port(L"70000", 8080) == 8080, "port invalide : defaut");

    // ---- sequence complete
    wchar_t tmp[MAX_PATH]; GetTempPathW(MAX_PATH, tmp);
    const std::wstring dir = std::wstring(tmp) + L"roaddeck-autolaunch-test-" + std::to_wstring(GetCurrentProcessId());
    CreateDirectoryW(dir.c_str(), nullptr);
    SetEnvironmentVariableW(L"LOCALAPPDATA", dir.c_str()); // journal du test hors du vrai %LOCALAPPDATA%
    SetEnvironmentVariableW(L"ROADDECK_AUTOLAUNCH", nullptr);
    char msg[512];
    auto setup = [&](unsigned short port, const std::wstring &marker) {
        SetEnvironmentVariableW(L"ROADDECK_AUTOLAUNCH_PORT", std::to_wstring(port).c_str());
        SetEnvironmentVariableW(L"ROADDECK_AUTOLAUNCH_CMD", (L"cmd.exe /c echo ok> \"" + marker + L"\"").c_str());
    };

    // 1. rien ne tourne : lancement (le temoin apparait), puis plus rien pendant la meme session
    unsigned short p1 = free_port();
    std::wstring m1 = dir + L"\\lance1.txt";
    setup(p1, m1);
    CHECK(rdlaunch::run(msg, sizeof(msg)) == Decision::Launch, "lancement");
    CHECK(wait_file(m1, 5000), "la commande a bien tourne (fichier temoin)");
    std::printf("  journal du jeu : %s\n", msg);
    std::wstring m1b = dir + L"\\lance1b.txt";
    setup(p1, m1b);
    CHECK(rdlaunch::run(msg, sizeof(msg)) == Decision::AlreadyRunning, "seconde tentative dans la meme session : refusee");
    Sleep(500);
    CHECK(!exists(m1b), "pas de second lancement");

    // 2. un serveur ecoute deja sur le port
    SOCKET srv = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    sockaddr_in a{}; a.sin_family = AF_INET; inet_pton(AF_INET, "127.0.0.1", &a.sin_addr);
    bind(srv, reinterpret_cast<sockaddr *>(&a), sizeof(a)); listen(srv, 4);
    int n = sizeof(a); getsockname(srv, reinterpret_cast<sockaddr *>(&a), &n);
    unsigned short p2 = ntohs(a.sin_port);
    CHECK(rdlaunch::port_answers(p2), "sonde : port occupe");
    std::wstring m2 = dir + L"\\lance2.txt";
    setup(p2, m2);
    CHECK(rdlaunch::run(msg, sizeof(msg)) == Decision::AlreadyRunning, "serveur deja la : pas de lancement");
    closesocket(srv);
    unsigned short p3 = free_port();
    CHECK(!rdlaunch::port_answers(p3), "sonde : port libre");

    // 3. le lanceur RoadDeck.exe tourne (son verrou existe), meme serveur arrete
    HANDLE lm = CreateMutexW(nullptr, TRUE, rdlaunch::launcher_mutex_name(p3).c_str());
    std::wstring m3 = dir + L"\\lance3.txt";
    setup(p3, m3);
    CHECK(rdlaunch::run(msg, sizeof(msg)) == Decision::AlreadyRunning, "lanceur deja la : pas de lancement");
    CloseHandle(lm);

    // 4. option coupee par la variable d'environnement
    unsigned short p4 = free_port();
    std::wstring m4 = dir + L"\\lance4.txt";
    setup(p4, m4);
    SetEnvironmentVariableW(L"ROADDECK_AUTOLAUNCH", L"0");
    CHECK(rdlaunch::run(msg, sizeof(msg)) == Decision::Disabled, "ROADDECK_AUTOLAUNCH=0 : desactive");
    SetEnvironmentVariableW(L"ROADDECK_AUTOLAUNCH", nullptr);

    // 5. commande introuvable : erreur journalisee, aucun plantage
    unsigned short p5 = free_port();
    SetEnvironmentVariableW(L"ROADDECK_AUTOLAUNCH_PORT", std::to_wstring(p5).c_str());
    SetEnvironmentVariableW(L"ROADDECK_AUTOLAUNCH_CMD", L"\"C:\\nexiste\\pas\\RoadDeck.exe\" --tray");
    CHECK(rdlaunch::run(msg, sizeof(msg)) == Decision::Launch && std::strstr(msg, "impossible") != nullptr, "commande introuvable : erreur journalisee");
    std::printf("  journal du jeu : %s\n", msg);
    CHECK(exists(dir + L"\\RoadDeck\\autolaunch.log"), "journal autolaunch.log ecrit");

    Sleep(300);
    for (const wchar_t *f : {L"\\lance1.txt", L"\\lance1b.txt", L"\\lance2.txt", L"\\lance3.txt", L"\\lance4.txt"}) DeleteFileW((dir + f).c_str());
    DeleteFileW((dir + L"\\RoadDeck\\autolaunch.log").c_str());
    RemoveDirectoryW((dir + L"\\RoadDeck").c_str());
    RemoveDirectoryW(dir.c_str());
    WSACleanup();
    std::printf("%s : %d verifications reussies, %d en echec\n", g_fail ? "ECHEC" : "OK", g_ok, g_fail);
    return g_fail ? 1 : 0;
}
