// Hote de test : charge la DLL comme le ferait le jeu, simule quelques frames.
#include <windows.h>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include "scssdk_telemetry.h"
#include "eurotrucks2/scssdk_eut2.h"
#include "common/scssdk_telemetry_common_configs.h"

struct Chan { scs_value_type_t type; scs_telemetry_channel_callback_t cb; scs_context_t ctx; };
static std::map<std::string, Chan> chans;
static std::map<scs_event_t, std::pair<scs_telemetry_event_callback_t, scs_context_t>> events;

SCSAPI_RESULT reg_ev(const scs_event_t e, const scs_telemetry_event_callback_t cb, const scs_context_t ctx) { events[e] = {cb, ctx}; return SCS_RESULT_ok; }
SCSAPI_RESULT unreg_ev(const scs_event_t e) { events.erase(e); return SCS_RESULT_ok; }
SCSAPI_RESULT reg_ch(const scs_string_t n, const scs_u32_t, const scs_value_type_t t, const scs_u32_t, const scs_telemetry_channel_callback_t cb, const scs_context_t ctx) { chans[n] = {t, cb, ctx}; return SCS_RESULT_ok; }
SCSAPI_RESULT unreg_ch(const scs_string_t n, const scs_u32_t, const scs_value_type_t) { chans.erase(n); return SCS_RESULT_ok; }
SCSAPI_VOID logf(const scs_log_type_t, const scs_string_t m) { std::printf("[log] %s\n", m); }

static void setf(const char *n, float v) { auto it = chans.find(n); if (it == chans.end()) return; scs_value_t x{}; x.type = SCS_VALUE_TYPE_float; x.value_float.value = v; it->second.cb(n, SCS_U32_NIL, &x, it->second.ctx); }
static void sets(const char *n, int v) { auto it = chans.find(n); if (it == chans.end()) return; scs_value_t x{}; x.type = SCS_VALUE_TYPE_s32; x.value_s32.value = v; it->second.cb(n, SCS_U32_NIL, &x, it->second.ctx); }
static void setu(const char *n, unsigned v) { auto it = chans.find(n); if (it == chans.end()) return; scs_value_t x{}; x.type = SCS_VALUE_TYPE_u32; x.value_u32.value = v; it->second.cb(n, SCS_U32_NIL, &x, it->second.ctx); }
static void setb(const char *n, bool v) { auto it = chans.find(n); if (it == chans.end()) return; scs_value_t x{}; x.type = SCS_VALUE_TYPE_bool; x.value_bool.value = v; it->second.cb(n, SCS_U32_NIL, &x, it->second.ctx); }

int main(int argc, char **argv)
{
    // pas de lancement automatique de RoadDeck depuis le faux jeu (sauf ROADDECK_AUTOLAUNCH defini a la main)
    if (!GetEnvironmentVariableA("ROADDECK_AUTOLAUNCH", nullptr, 0)) SetEnvironmentVariableA("ROADDECK_AUTOLAUNCH", "0");
    const char *dll = argc > 1 ? argv[1] : "roaddeck_telemetry.dll";
    int frames = argc > 2 ? atoi(argv[2]) : 60;
    HMODULE h = LoadLibraryA(dll);
    if (!h) { std::printf("LoadLibrary a echoue (%lu)\n", GetLastError()); return 1; }
    auto init = (scs_result_t(SCSAPIFUNC *)(scs_u32_t, const scs_telemetry_init_params_t *))GetProcAddress(h, "scs_telemetry_init");
    auto shut = (void(SCSAPIFUNC *)())GetProcAddress(h, "scs_telemetry_shutdown");
    if (!init || !shut) { std::printf("exports manquants\n"); return 1; }

    scs_telemetry_init_params_v101_t p{};
    p.common.game_name = "Euro Truck Simulator 2";
    p.common.game_id = SCS_GAME_ID_EUT2;
    p.common.game_version = SCS_MAKE_VERSION(1, 18);
    p.common.log = logf;
    p.register_for_event = reg_ev; p.unregister_from_event = unreg_ev;
    p.register_for_channel = reg_ch; p.unregister_from_channel = unreg_ch;

    if (init(SCS_TELEMETRY_VERSION_1_00, &p) != SCS_RESULT_unsupported) { std::printf("version 1.00 aurait du etre refusee\n"); }
    if (init(SCS_TELEMETRY_VERSION_1_01, &p) != SCS_RESULT_ok) { std::printf("init a echoue\n"); return 1; }
    std::printf("init ok : %zu canaux, %zu evenements\n", chans.size(), events.size());

    // Config camion + mission
    scs_named_value_t truck[4] = {};
    truck[0].name = SCS_TELEMETRY_CONFIG_ATTRIBUTE_brand; truck[0].index = SCS_U32_NIL; truck[0].value.type = SCS_VALUE_TYPE_string; truck[0].value.value_string.value = "Testeur";
    truck[1].name = SCS_TELEMETRY_CONFIG_ATTRIBUTE_name; truck[1].index = SCS_U32_NIL; truck[1].value.type = SCS_VALUE_TYPE_string; truck[1].value.value_string.value = "Modele \"X\"";
    truck[2].name = SCS_TELEMETRY_CONFIG_ATTRIBUTE_fuel_capacity; truck[2].index = SCS_U32_NIL; truck[2].value.type = SCS_VALUE_TYPE_float; truck[2].value.value_float.value = 800.f;
    scs_telemetry_configuration_t cfg{SCS_TELEMETRY_CONFIG_truck, truck};
    events[SCS_TELEMETRY_EVENT_configuration].first(SCS_TELEMETRY_EVENT_configuration, &cfg, nullptr);

    scs_named_value_t job[4] = {};
    job[0].name = SCS_TELEMETRY_CONFIG_ATTRIBUTE_destination_city; job[0].index = SCS_U32_NIL; job[0].value.type = SCS_VALUE_TYPE_string; job[0].value.value_string.value = "Montpellier";
    job[1].name = SCS_TELEMETRY_CONFIG_ATTRIBUTE_income; job[1].index = SCS_U32_NIL; job[1].value.type = SCS_VALUE_TYPE_u64; job[1].value.value_u64.value = 12345;
    job[2].name = SCS_TELEMETRY_CONFIG_ATTRIBUTE_cargo_mass; job[2].index = SCS_U32_NIL; job[2].value.type = SCS_VALUE_TYPE_float; job[2].value.value_float.value = 18000.f;
    scs_telemetry_configuration_t jcfg{SCS_TELEMETRY_CONFIG_job, job};
    events[SCS_TELEMETRY_EVENT_configuration].first(SCS_TELEMETRY_EVENT_configuration, &jcfg, nullptr);

    events[SCS_TELEMETRY_EVENT_started].first(SCS_TELEMETRY_EVENT_started, nullptr, nullptr);
    for (int i = 0; i < frames; ++i) {
        setf("truck.speed", 20.0f + i * 0.1f);
        setf("truck.engine.rpm", 1300.f);
        sets("truck.displayed.gear", 11);
        setu("game.time", 600 + i);
        setb("truck.lblinker", (i / 10) % 2 == 0);
        setf("truck.navigation.speed.limit", 22.2f);
        events[SCS_TELEMETRY_EVENT_frame_end].first(SCS_TELEMETRY_EVENT_frame_end, nullptr, nullptr);
        Sleep(16);
    }
    shut();
    std::printf("shutdown ok\n");
    FreeLibrary(h);
    std::printf("FreeLibrary ok\n");
    return 0;
}
