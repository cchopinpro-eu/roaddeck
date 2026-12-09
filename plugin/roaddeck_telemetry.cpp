// RoadDeck - plugin de telemetrie pour Euro Truck Simulator 2
// Envoie l'etat du camion en JSON compact par UDP vers 127.0.0.1:30001 (~20 Hz).
//
// Principe :
//  - les callbacks du SDK (thread principal du jeu) ecrivent dans `g_work`
//  - a chaque fin de frame, `g_work` est copie dans `g_shared` sous mutex
//  - un thread d'envoi lit `g_shared` toutes les 50 ms, serialise et envoie
//    sur une socket UDP non bloquante. Toute erreur d'envoi est ignoree.
//  - au chargement, un thread a part lance RoadDeck s'il ne tourne pas deja (autolaunch.h) :
//    rien n'attend sur le thread du jeu, toute erreur est avalee et journalisee.

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>

#include "scssdk_telemetry.h"
#include "eurotrucks2/scssdk_eut2.h"
#include "eurotrucks2/scssdk_telemetry_eut2.h"
#include "amtrucks/scssdk_ats.h"
#include "amtrucks/scssdk_telemetry_ats.h"
#include "common/scssdk_telemetry_common_configs.h"
#include "common/scssdk_telemetry_common_channels.h"
#include "common/scssdk_telemetry_truck_common_channels.h"
#include "common/scssdk_telemetry_trailer_common_channels.h"
#include "common/scssdk_telemetry_job_common_channels.h"

#include "autolaunch.h"

#pragma comment(lib, "ws2_32.lib")

namespace {

const char *const kTargetHost = "127.0.0.1";
const unsigned short kTargetPort = 30001;
const int kSendIntervalMs = 50;

struct Vec3d { double x = 0, y = 0, z = 0; };

struct State {
    // Etat du jeu
    bool paused = true;
    unsigned int gameTime = 0;     // minutes depuis le debut de la partie
    int restStop = 0;              // minutes avant la prochaine pause obligatoire
    float localScale = 0;          // acceleration du temps

    // Conduite
    float speed = 0;               // m/s
    float rpm = 0;
    int gear = 0;                  // rapport affiche
    float cruise = 0;              // m/s, 0 = inactif
    float navDistance = 0;         // m
    float navTime = 0;             // s
    float navSpeedLimit = 0;       // m/s
    float throttle = 0, brake = 0;

    // Carburant
    float fuel = 0;                // litres
    float fuelRange = 0;           // km
    float fuelAvg = 0;             // l/km
    bool fuelWarning = false;
    float adblue = 0;

    // Position
    Vec3d pos;
    float heading = 0, pitch = 0, roll = 0;

    // Signalisation / feux
    bool lBlinker = false, rBlinker = false;     // commande
    bool lBlinkLight = false, rBlinkLight = false; // ampoule (clignote)
    bool hazard = false;
    bool parkingLights = false, lowBeam = false, highBeam = false, beacon = false;
    bool parkingBrake = false, motorBrake = false;
    unsigned int retarder = 0;
    bool engineOn = false, electricOn = false;
    float waterTemp = 0, oilPressure = 0, airPressure = 0, battery = 0;

    // Usure
    float wearEngine = 0, wearTrans = 0, wearCabin = 0, wearChassis = 0, wearWheels = 0;
    float odometer = 0;            // km

    // Remorque 0
    bool trailerConnected = false;
    float trailerCargoDamage = 0;
    float trailerWearBody = 0, trailerWearChassis = 0, trailerWearWheels = 0;
    std::string trailerName, trailerBrand;

    // Mission
    float jobCargoDamage = 0;
    bool hasJob = false;
    std::string srcCity, srcCompany, dstCity, dstCompany, cargo;
    float cargoMass = 0;
    unsigned long long income = 0;
    unsigned int deliveryTime = 0;
    unsigned int plannedKm = 0;
    bool cargoLoaded = false;
    bool specialJob = false;
    std::string jobMarket;

    // Camion (config)
    std::string brand, model, plate;
    float fuelCapacity = 0;
    float rpmLimit = 0;
    unsigned int forwardGears = 0, reverseGears = 0;

    // Derniere amende (evenement player.fined) ; fineCount augmente a chaque amende
    std::string fineOffence;
    long long fineAmount = 0;
    unsigned int fineCount = 0;

    // Divers
    std::string game;
    unsigned int counter = 0;      // incremente a chaque frame
};

State g_work;                 // modifie uniquement par le thread du jeu
State g_shared;               // copie protegee par g_mutex
std::mutex g_mutex;
std::condition_variable g_cv;
std::thread g_sender;
std::atomic<bool> g_running{false};
std::atomic<bool> g_wsaOk{false};
scs_log_t g_log = nullptr;

void log_msg(const char *msg)
{
    if (g_log) {
        g_log(SCS_LOG_TYPE_message, msg);
    }
}

// Lancement automatique de RoadDeck (autolaunch.h). Le resultat est ecrit par le thread de lancement puis recopie
// dans le journal du jeu par le thread du jeu (fin de frame) : le log du SDK n'est appele que depuis ce thread.
char g_launchMsg[512];
std::atomic<bool> g_launchMsgReady{false};

void autolaunch_work()
{
    try {
        rdlaunch::run(g_launchMsg, sizeof(g_launchMsg));
        g_launchMsgReady.store(true);
    } catch (...) {
    }
}

DWORD WINAPI autolaunch_thread(LPVOID module)
{
    autolaunch_work();
    // libere la reference prise par start_autolaunch (la DLL peut alors etre dechargee)
    FreeLibraryAndExitThread(static_cast<HMODULE>(module), 0);
}

void start_autolaunch()
{
    try {
        // reference sur la DLL tant que le thread tourne : "sdk unload" pendant le lancement ne la retire pas
        HMODULE self = nullptr;
        if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, reinterpret_cast<LPCWSTR>(&autolaunch_thread), &self)) return;
        HANDLE t = CreateThread(nullptr, 0, autolaunch_thread, self, 0, nullptr);
        if (t) CloseHandle(t);
        else FreeLibrary(self);
    } catch (...) {
    }
}

// ----------------------------------------------------------------- JSON

void json_str(std::string &out, const std::string &s)
{
    out.push_back('"');
    for (unsigned char c : s) {
        switch (c) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
            if (c < 0x20) {
                char buf[8];
                std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                out += buf;
            } else {
                out.push_back(static_cast<char>(c)); // UTF-8 conserve tel quel
            }
        }
    }
    out.push_back('"');
}

void kv_f(std::string &out, const char *k, double v, int prec = 3)
{
    char buf[64];
    if (!(v == v) || v > 1e15 || v < -1e15) v = 0; // NaN / infini
    std::snprintf(buf, sizeof(buf), "\"%s\":%.*f,", k, prec, v);
    out += buf;
}

void kv_i(std::string &out, const char *k, long long v)
{
    char buf[64];
    std::snprintf(buf, sizeof(buf), "\"%s\":%lld,", k, v);
    out += buf;
}

void kv_b(std::string &out, const char *k, bool v)
{
    out += '"'; out += k; out += "\":"; out += v ? "1," : "0,";
}

void kv_s(std::string &out, const char *k, const std::string &v)
{
    out += '"'; out += k; out += "\":"; json_str(out, v); out += ',';
}

void close_obj(std::string &out)
{
    if (!out.empty() && out.back() == ',') out.back() = '}';
    else out.push_back('}');
}

std::string serialize(const State &s)
{
    std::string o;
    o.reserve(1400);
    o += "{\"v\":1,";
    kv_s(o, "game", s.game);
    kv_i(o, "n", s.counter);
    kv_b(o, "p", s.paused);
    kv_i(o, "gt", s.gameTime);
    kv_i(o, "rs", s.restStop);
    kv_f(o, "ts", s.localScale, 2);

    kv_f(o, "spd", s.speed, 3);
    kv_f(o, "rpm", s.rpm, 0);
    kv_i(o, "g", s.gear);
    kv_f(o, "cc", s.cruise, 3);
    kv_f(o, "thr", s.throttle, 2);
    kv_f(o, "brk", s.brake, 2);
    kv_f(o, "lim", s.navSpeedLimit, 3);
    kv_f(o, "nd", s.navDistance, 0);
    kv_f(o, "nt", s.navTime, 0);

    kv_f(o, "fuel", s.fuel, 2);
    kv_f(o, "frng", s.fuelRange, 1);
    kv_f(o, "fcon", s.fuelAvg, 4);
    kv_b(o, "fw", s.fuelWarning);
    kv_f(o, "adb", s.adblue, 1);

    kv_f(o, "x", s.pos.x, 2);
    kv_f(o, "y", s.pos.y, 2);
    kv_f(o, "z", s.pos.z, 2);
    kv_f(o, "hd", s.heading, 5);

    kv_b(o, "bl", s.lBlinker);
    kv_b(o, "br", s.rBlinker);
    kv_b(o, "bll", s.lBlinkLight);
    kv_b(o, "brl", s.rBlinkLight);
    kv_b(o, "hz", s.hazard);
    kv_b(o, "lp", s.parkingLights);
    kv_b(o, "lb", s.lowBeam);
    kv_b(o, "hb", s.highBeam);
    kv_b(o, "bc", s.beacon);
    kv_b(o, "pb", s.parkingBrake);
    kv_b(o, "mb", s.motorBrake);
    kv_i(o, "ret", s.retarder);
    kv_b(o, "eng", s.engineOn);
    kv_b(o, "ele", s.electricOn);
    kv_f(o, "wt", s.waterTemp, 1);
    kv_f(o, "op", s.oilPressure, 1);
    kv_f(o, "ap", s.airPressure, 1);
    kv_f(o, "bat", s.battery, 1);

    o += "\"wear\":{";
    kv_f(o, "en", s.wearEngine, 4);
    kv_f(o, "tr", s.wearTrans, 4);
    kv_f(o, "ca", s.wearCabin, 4);
    kv_f(o, "ch", s.wearChassis, 4);
    kv_f(o, "wh", s.wearWheels, 4);
    close_obj(o); o += ',';
    kv_f(o, "odo", s.odometer, 1);

    o += "\"truck\":{";
    kv_s(o, "brand", s.brand);
    kv_s(o, "name", s.model);
    kv_s(o, "plate", s.plate);
    kv_f(o, "fcap", s.fuelCapacity, 1);
    kv_f(o, "rpmMax", s.rpmLimit, 0);
    kv_i(o, "gf", s.forwardGears);
    kv_i(o, "gr", s.reverseGears);
    close_obj(o); o += ',';

    o += "\"trl\":{";
    kv_b(o, "con", s.trailerConnected);
    kv_s(o, "name", s.trailerName);
    kv_s(o, "brand", s.trailerBrand);
    kv_f(o, "cd", s.trailerCargoDamage, 4);
    kv_f(o, "bo", s.trailerWearBody, 4);
    kv_f(o, "ch", s.trailerWearChassis, 4);
    kv_f(o, "wh", s.trailerWearWheels, 4);
    close_obj(o); o += ',';

    o += "\"job\":{";
    kv_b(o, "on", s.hasJob);
    kv_s(o, "sc", s.srcCity);
    kv_s(o, "sco", s.srcCompany);
    kv_s(o, "dc", s.dstCity);
    kv_s(o, "dco", s.dstCompany);
    kv_s(o, "cargo", s.cargo);
    kv_f(o, "mass", s.cargoMass, 0);
    kv_i(o, "inc", static_cast<long long>(s.income));
    kv_i(o, "dl", s.deliveryTime);
    kv_i(o, "km", s.plannedKm);
    kv_b(o, "ld", s.cargoLoaded);
    kv_b(o, "sp", s.specialJob);
    kv_s(o, "mkt", s.jobMarket);
    kv_f(o, "cd", s.jobCargoDamage, 4);
    close_obj(o);

    if (s.fineCount) {
        o += ",\"fine\":{";
        kv_s(o, "offence", s.fineOffence);
        kv_i(o, "amount", s.fineAmount);
        kv_i(o, "n", s.fineCount);
        close_obj(o);
    }

    o += '}';
    return o;
}

// ----------------------------------------------------------------- envoi UDP

void sender_loop()
{
    SOCKET sock = INVALID_SOCKET;
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(kTargetPort);
    inet_pton(AF_INET, kTargetHost, &addr.sin_addr);

    State snap;
    while (g_running.load()) {
        {
            std::unique_lock<std::mutex> lock(g_mutex);
            g_cv.wait_for(lock, std::chrono::milliseconds(kSendIntervalMs), [] { return !g_running.load(); });
            if (!g_running.load()) break;
            snap = g_shared;
        }

        try {
            if (sock == INVALID_SOCKET && g_wsaOk.load()) {
                sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
                if (sock != INVALID_SOCKET) {
                    u_long nonBlocking = 1;
                    ioctlsocket(sock, FIONBIO, &nonBlocking);
                }
            }
            if (sock != INVALID_SOCKET) {
                const std::string payload = serialize(snap);
                const int r = sendto(sock, payload.data(), static_cast<int>(payload.size()), 0,
                                     reinterpret_cast<const sockaddr *>(&addr), sizeof(addr));
                if (r == SOCKET_ERROR) {
                    const int err = WSAGetLastError();
                    // WSAEWOULDBLOCK / WSAECONNRESET (personne n'ecoute) : on ignore.
                    if (err != WSAEWOULDBLOCK && err != WSAECONNRESET) {
                        closesocket(sock);
                        sock = INVALID_SOCKET; // sera recreee au prochain tour
                    }
                }
            }
        } catch (...) {
            // Ne jamais laisser une exception remonter dans le jeu.
        }
    }

    if (sock != INVALID_SOCKET) closesocket(sock);
}

void publish_frame()
{
    g_work.counter++;
    std::lock_guard<std::mutex> lock(g_mutex);
    g_shared = g_work;
}

// ----------------------------------------------------------------- callbacks canaux

#define CB(name) SCSAPI_VOID name(const scs_string_t, const scs_u32_t, const scs_value_t *const value, const scs_context_t context)

CB(cb_float)
{
    float *t = static_cast<float *>(context);
    *t = value ? value->value_float.value : 0.0f;
}

CB(cb_bool)
{
    bool *t = static_cast<bool *>(context);
    *t = value ? (value->value_bool.value != 0) : false;
}

CB(cb_s32)
{
    int *t = static_cast<int *>(context);
    *t = value ? value->value_s32.value : 0;
}

CB(cb_u32)
{
    unsigned int *t = static_cast<unsigned int *>(context);
    *t = value ? value->value_u32.value : 0;
}

CB(cb_placement)
{
    (void)context;
    if (!value) return;
    const scs_value_dplacement_t &p = value->value_dplacement;
    g_work.pos.x = p.position.x;
    g_work.pos.y = p.position.y;
    g_work.pos.z = p.position.z;
    g_work.heading = p.orientation.heading;
    g_work.pitch = p.orientation.pitch;
    g_work.roll = p.orientation.roll;
}

#undef CB

// ----------------------------------------------------------------- callbacks evenements

const scs_value_t *find_attr(const scs_named_value_t *attrs, const char *name, scs_u32_t index = SCS_U32_NIL)
{
    for (const scs_named_value_t *a = attrs; a && a->name; ++a) {
        if (std::strcmp(a->name, name) == 0 && (index == SCS_U32_NIL || a->index == index)) {
            return &a->value;
        }
    }
    return nullptr;
}

std::string attr_str(const scs_named_value_t *attrs, const char *name)
{
    const scs_value_t *v = find_attr(attrs, name);
    if (v && v->type == SCS_VALUE_TYPE_string && v->value_string.value) return v->value_string.value;
    return std::string();
}

double attr_num(const scs_named_value_t *attrs, const char *name)
{
    const scs_value_t *v = find_attr(attrs, name);
    if (!v) return 0;
    switch (v->type) {
    case SCS_VALUE_TYPE_float: return v->value_float.value;
    case SCS_VALUE_TYPE_double: return v->value_double.value;
    case SCS_VALUE_TYPE_s32: return v->value_s32.value;
    case SCS_VALUE_TYPE_u32: return v->value_u32.value;
    case SCS_VALUE_TYPE_u64: return static_cast<double>(v->value_u64.value);
    case SCS_VALUE_TYPE_s64: return static_cast<double>(v->value_s64.value);
    case SCS_VALUE_TYPE_bool: return v->value_bool.value ? 1 : 0;
    default: return 0;
    }
}

unsigned long long attr_u64(const scs_named_value_t *attrs, const char *name)
{
    const scs_value_t *v = find_attr(attrs, name);
    if (!v) return 0;
    if (v->type == SCS_VALUE_TYPE_u64) return v->value_u64.value;
    if (v->type == SCS_VALUE_TYPE_s64) return v->value_s64.value < 0 ? 0 : static_cast<unsigned long long>(v->value_s64.value);
    const double d = attr_num(attrs, name);
    return d < 0 ? 0 : static_cast<unsigned long long>(d);
}

SCSAPI_VOID ev_frame_end(const scs_event_t, const void *const, const scs_context_t)
{
    publish_frame();
    if (g_launchMsgReady.load(std::memory_order_relaxed) && g_launchMsgReady.exchange(false)) log_msg(g_launchMsg);
}

SCSAPI_VOID ev_pause(const scs_event_t event, const void *const, const scs_context_t)
{
    g_work.paused = (event == SCS_TELEMETRY_EVENT_paused);
    publish_frame();
}

SCSAPI_VOID ev_config(const scs_event_t, const void *const event_info, const scs_context_t)
{
    if (!event_info) return;
    const scs_telemetry_configuration_t *cfg = static_cast<const scs_telemetry_configuration_t *>(event_info);
    if (!cfg->id) return;
    const scs_named_value_t *a = cfg->attributes;
    const std::string id = cfg->id;

    if (id == SCS_TELEMETRY_CONFIG_truck) {
        g_work.brand = attr_str(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_brand);
        g_work.model = attr_str(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_name);
        g_work.plate = attr_str(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_license_plate);
        g_work.fuelCapacity = static_cast<float>(attr_num(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_fuel_capacity));
        g_work.rpmLimit = static_cast<float>(attr_num(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_rpm_limit));
        g_work.forwardGears = static_cast<unsigned int>(attr_num(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_forward_gear_count));
        g_work.reverseGears = static_cast<unsigned int>(attr_num(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_reverse_gear_count));
    } else if (id == SCS_TELEMETRY_CONFIG_job) {
        g_work.hasJob = a && a->name != nullptr;
        g_work.srcCity = attr_str(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_source_city);
        g_work.srcCompany = attr_str(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_source_company);
        g_work.dstCity = attr_str(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_destination_city);
        g_work.dstCompany = attr_str(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_destination_company);
        g_work.cargo = attr_str(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_cargo);
        g_work.cargoMass = static_cast<float>(attr_num(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_cargo_mass));
        g_work.income = attr_u64(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_income);
        g_work.deliveryTime = static_cast<unsigned int>(attr_num(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_delivery_time));
        g_work.plannedKm = static_cast<unsigned int>(attr_num(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_planned_distance_km));
        g_work.cargoLoaded = attr_num(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_is_cargo_loaded) != 0;
        g_work.specialJob = attr_num(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_special_job) != 0;
        g_work.jobMarket = attr_str(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_job_market);
    } else if (id == "trailer" || id == "trailer.0") {
        g_work.trailerName = attr_str(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_name);
        g_work.trailerBrand = attr_str(a, SCS_TELEMETRY_CONFIG_ATTRIBUTE_brand);
    }
    publish_frame();
}

SCSAPI_VOID ev_gameplay(const scs_event_t, const void *const event_info, const scs_context_t)
{
    if (!event_info) return;
    const scs_telemetry_gameplay_event_t *ev = static_cast<const scs_telemetry_gameplay_event_t *>(event_info);
    if (!ev->id) return;
    const std::string id = ev->id;
    if (id == SCS_TELEMETRY_GAMEPLAY_EVENT_job_delivered || id == SCS_TELEMETRY_GAMEPLAY_EVENT_job_cancelled) {
        g_work.hasJob = false;
        publish_frame();
    } else if (id == SCS_TELEMETRY_GAMEPLAY_EVENT_player_fined) {
        // feu rouge grille (red_signal), sens interdit (wrong_way), feux eteints (no_lights), exces de vitesse...
        g_work.fineOffence = attr_str(ev->attributes, SCS_TELEMETRY_GAMEPLAY_EVENT_ATTRIBUTE_fine_offence);
        g_work.fineAmount = static_cast<long long>(attr_num(ev->attributes, SCS_TELEMETRY_GAMEPLAY_EVENT_ATTRIBUTE_fine_amount));
        g_work.fineCount++;
        publish_frame();
    }
}

// ----------------------------------------------------------------- enregistrement

scs_telemetry_register_for_channel_t g_reg = nullptr;

void reg(const char *name, scs_value_type_t type, scs_telemetry_channel_callback_t cb, void *ctx,
         scs_u32_t flags = SCS_TELEMETRY_CHANNEL_FLAG_none)
{
    if (!g_reg) return;
    const scs_result_t r = g_reg(name, SCS_U32_NIL, type, flags, cb, ctx);
    if (r != SCS_RESULT_ok) {
        char buf[200];
        std::snprintf(buf, sizeof(buf), "[RoadDeck] canal indisponible : %s", name);
        log_msg(buf);
    }
}

void stop_sender()
{
    if (g_running.exchange(false)) {
        g_cv.notify_all();
    }
    if (g_sender.joinable()) {
        try { g_sender.join(); } catch (...) {}
    }
    if (g_wsaOk.exchange(false)) {
        WSACleanup();
    }
}

} // namespace

// ----------------------------------------------------------------- API exportee

SCSAPI_RESULT scs_telemetry_init(const scs_u32_t version, const scs_telemetry_init_params_t *const params)
{
    if (version != SCS_TELEMETRY_VERSION_1_01) {
        return SCS_RESULT_unsupported;
    }
    try {
        const scs_telemetry_init_params_v101_t *const p = static_cast<const scs_telemetry_init_params_v101_t *>(params);
        g_log = p->common.log;
        g_work = State();
        g_work.game = p->common.game_id ? p->common.game_id : "";
        g_work.paused = true; // le jeu demarre en pause

        const bool events_ok =
            p->register_for_event(SCS_TELEMETRY_EVENT_frame_end, ev_frame_end, nullptr) == SCS_RESULT_ok &&
            p->register_for_event(SCS_TELEMETRY_EVENT_paused, ev_pause, nullptr) == SCS_RESULT_ok &&
            p->register_for_event(SCS_TELEMETRY_EVENT_started, ev_pause, nullptr) == SCS_RESULT_ok;
        if (!events_ok) {
            p->common.log(SCS_LOG_TYPE_error, "[RoadDeck] impossible d'enregistrer les evenements de base");
            return SCS_RESULT_generic_error;
        }
        p->register_for_event(SCS_TELEMETRY_EVENT_configuration, ev_config, nullptr);
        p->register_for_event(SCS_TELEMETRY_EVENT_gameplay, ev_gameplay, nullptr); // absent sur les vieilles versions

        g_reg = p->register_for_channel;
        State &w = g_work;
        const scs_value_type_t F = SCS_VALUE_TYPE_float, B = SCS_VALUE_TYPE_bool,
                               S = SCS_VALUE_TYPE_s32, U = SCS_VALUE_TYPE_u32;

        reg(SCS_TELEMETRY_CHANNEL_game_time, U, cb_u32, &w.gameTime);
        reg(SCS_TELEMETRY_CHANNEL_next_rest_stop, S, cb_s32, &w.restStop);
        reg(SCS_TELEMETRY_CHANNEL_local_scale, F, cb_float, &w.localScale);

        reg(SCS_TELEMETRY_TRUCK_CHANNEL_world_placement, SCS_VALUE_TYPE_dplacement, cb_placement, nullptr);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_speed, F, cb_float, &w.speed);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_engine_rpm, F, cb_float, &w.rpm);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_displayed_gear, S, cb_s32, &w.gear);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_cruise_control, F, cb_float, &w.cruise);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_effective_throttle, F, cb_float, &w.throttle);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_effective_brake, F, cb_float, &w.brake);

        reg(SCS_TELEMETRY_TRUCK_CHANNEL_fuel, F, cb_float, &w.fuel);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_fuel_range, F, cb_float, &w.fuelRange);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_fuel_average_consumption, F, cb_float, &w.fuelAvg);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_fuel_warning, B, cb_bool, &w.fuelWarning);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_adblue, F, cb_float, &w.adblue);

        reg(SCS_TELEMETRY_TRUCK_CHANNEL_navigation_distance, F, cb_float, &w.navDistance);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_navigation_time, F, cb_float, &w.navTime);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_navigation_speed_limit, F, cb_float, &w.navSpeedLimit);

        reg(SCS_TELEMETRY_TRUCK_CHANNEL_lblinker, B, cb_bool, &w.lBlinker);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_rblinker, B, cb_bool, &w.rBlinker);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_light_lblinker, B, cb_bool, &w.lBlinkLight);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_light_rblinker, B, cb_bool, &w.rBlinkLight);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_hazard_warning, B, cb_bool, &w.hazard);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_light_parking, B, cb_bool, &w.parkingLights);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_light_low_beam, B, cb_bool, &w.lowBeam);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_light_high_beam, B, cb_bool, &w.highBeam);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_light_beacon, B, cb_bool, &w.beacon);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_parking_brake, B, cb_bool, &w.parkingBrake);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_motor_brake, B, cb_bool, &w.motorBrake);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_retarder_level, U, cb_u32, &w.retarder);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_engine_enabled, B, cb_bool, &w.engineOn);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_electric_enabled, B, cb_bool, &w.electricOn);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_water_temperature, F, cb_float, &w.waterTemp);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_oil_pressure, F, cb_float, &w.oilPressure);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_brake_air_pressure, F, cb_float, &w.airPressure);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_battery_voltage, F, cb_float, &w.battery);

        reg(SCS_TELEMETRY_TRUCK_CHANNEL_wear_engine, F, cb_float, &w.wearEngine);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_wear_transmission, F, cb_float, &w.wearTrans);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_wear_cabin, F, cb_float, &w.wearCabin);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_wear_chassis, F, cb_float, &w.wearChassis);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_wear_wheels, F, cb_float, &w.wearWheels);
        reg(SCS_TELEMETRY_TRUCK_CHANNEL_odometer, F, cb_float, &w.odometer);

        reg(SCS_TELEMETRY_JOB_CHANNEL_cargo_damage, F, cb_float, &w.jobCargoDamage);
        reg("trailer.0.connected", B, cb_bool, &w.trailerConnected);
        reg("trailer.0.cargo.damage", F, cb_float, &w.trailerCargoDamage);
        reg("trailer.0.wear.body", F, cb_float, &w.trailerWearBody);
        reg("trailer.0.wear.chassis", F, cb_float, &w.trailerWearChassis);
        reg("trailer.0.wear.wheels", F, cb_float, &w.trailerWearWheels);

        {
            std::lock_guard<std::mutex> lock(g_mutex);
            g_shared = g_work;
        }

        WSADATA wsa;
        g_wsaOk.store(WSAStartup(MAKEWORD(2, 2), &wsa) == 0);
        g_running.store(true);
        g_sender = std::thread(sender_loop);

        log_msg("[RoadDeck] plugin initialise, envoi UDP vers 127.0.0.1:30001");
        start_autolaunch();
        return SCS_RESULT_ok;
    } catch (...) {
        stop_sender();
        return SCS_RESULT_generic_error;
    }
}

SCSAPI_VOID scs_telemetry_shutdown(void)
{
    try {
        stop_sender();
    } catch (...) {
    }
    g_reg = nullptr;
    g_log = nullptr;
}

BOOL APIENTRY DllMain(HMODULE, DWORD reason, LPVOID)
{
    if (reason == DLL_PROCESS_DETACH) {
        // Securite : si le jeu decharge la DLL sans appeler shutdown, on signale
        // seulement l'arret (pas de join dans DllMain, interdit par le loader lock).
        g_running.store(false);
        g_cv.notify_all();
        if (g_sender.joinable()) g_sender.detach();
    }
    return TRUE;
}
