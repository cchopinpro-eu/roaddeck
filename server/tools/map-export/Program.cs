// RoadDeck - exporteur de données cartographiques ETS2 (lecture seule des archives du jeu et des mods).
//
// S'appuie sur ts-map (MIT, https://github.com/dariowouters/ts-map) pour lire les archives (HashFS v2, zip),
// les définitions et les secteurs .base ; ajoute la lecture des courbes de navigation des prefabs (.ppd)
// nécessaires au routage. Écrit un fichier JSON brut par monde (map/<monde>.mbd) : <out>/<monde>.raw.json.
// Ce fichier est ensuite transformé par server/tools/build-map.js (graphe de routage + données de rendu).
//
// Usage : map-export --game "C:\Games\Euro Truck Simulator 2" [--mod "...\mod.scs"]... --out <dossier> [--world europe] [--locale fr_fr]
// Un mod de carte autonome (ex. Paris Suburbs : map/idf.mbd) remplace des définitions de base (villes, routes) :
// on exporte donc chaque monde dans un passage séparé (europe sans le mod, idf avec).
//
// map-export --probe --mod <scs>... : inventaire de chaque archive, sans rien exporter (JSON sur la sortie standard) :
//   [{ "path", "ok", "mbd": [noms des map/*.mbd], "sectors": { "<dossier de map/>": nb de .base }, "def": [...] }]
// où "def" liste les familles de définitions de carte présentes (world, city, country, company, ferry).
// Sert à build-map.js pour classer les mods actifs : carte autonome, extension de la carte Europe, ou sans carte.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using TsMap;
using TsMap.Common;
using TsMap.FileSystem;
using TsMap.Helpers;
using TsMap.TsItem;

namespace RoadDeck.MapExport
{
    internal static class Program
    {
        static readonly FieldInfo SectorField = typeof(TsItem).GetField("Sector", BindingFlags.NonPublic | BindingFlags.Instance);
        static readonly FieldInfo MapItemsField = typeof(TsMapper).GetField("MapItems", BindingFlags.NonPublic | BindingFlags.Instance);
        static readonly FieldInfo FerryConnField = typeof(TsMapper).GetField("_ferryConnectionLookup", BindingFlags.NonPublic | BindingFlags.Instance);
        static readonly FieldInfo FerryTrainField = typeof(TsFerryItem).GetField("_train", BindingFlags.NonPublic | BindingFlags.Instance);
        static readonly Regex WorldRe = new Regex(@"^map/([^/]+)/", RegexOptions.Compiled);

        static void Log(string s) => Console.Error.WriteLine($"[{DateTime.Now:HH:mm:ss}] {s}");

        static string WorldOf(TsItem it)
        {
            var sec = SectorField?.GetValue(it) as TsSector;
            if (sec == null) return "?";
            var m = WorldRe.Match(sec.FilePath ?? "");
            return m.Success ? m.Groups[1].Value : "?";
        }

        static int Main(string[] args)
        {
            string game = null, outDir = null, locale = "fr_fr";
            var only = new HashSet<string>();
            var mods = new List<string>();
            var probe = false;
            for (var i = 0; i < args.Length; i++)
            {
                if (args[i] == "--probe") probe = true;
                else if (args[i] == "--game") game = args[++i];
                else if (args[i] == "--mod") mods.Add(args[++i]);
                else if (args[i] == "--out") outDir = args[++i];
                else if (args[i] == "--locale") locale = args[++i];
                else if (args[i] == "--world") only.Add(args[++i]);
            }
            if (probe) return Probe(mods);
            if (game == null || outDir == null)
            {
                Console.Error.WriteLine("usage: map-export --game <dir> [--mod <scs>]... --out <dir> [--locale fr_fr]");
                return 2;
            }
            Directory.CreateDirectory(outDir);
            CultureInfo.DefaultThreadCurrentCulture = CultureInfo.InvariantCulture;
            CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
            var stdout = Console.Out;
            Console.SetOut(TextWriter.Null); // ts-map journalise beaucoup sur la console (copie dans %LOCALAPPDATA%\ts-map\TsMap.log)

            var t0 = DateTime.Now;
            var modList = mods.Select(p => new Mod(p) { Load = true }).ToList();
            var mapper = new TsMapper(game, modList);
            Log($"Lecture des archives ({game}, {mods.Count} mod(s))...");
            mapper.Parse();
            Log($"ts-map : {mapper.Roads.Count} routes, {mapper.Prefabs.Count} prefabs, {mapper.Cities.Count} villes, {mapper.Nodes.Count} nœuds en {(DateTime.Now - t0).TotalSeconds:F0} s");

            var mapItems = (List<TsItem>) MapItemsField.GetValue(mapper);
            var companies = mapItems.OfType<TsCompanyItem>().ToList();
            var companyNames = ReadCompanyNames();
            var cityNames = new Dictionary<ulong, string>();

            var worlds = new SortedSet<string>();
            foreach (var r in mapper.Roads) worlds.Add(WorldOf(r));
            foreach (var p in mapper.Prefabs) worlds.Add(WorldOf(p));
            worlds.Remove("?");
            if (only.Count > 0) worlds.IntersectWith(only);
            var ppdCache = new Dictionary<string, Ppd>();

            var summary = new List<string>();
            foreach (var world in worlds)
            {
                var file = Path.Combine(outDir, $"{world}.raw.json");
                var tmp = file + ".tmp";
                var st = new Stats();
                using (var sw = new StreamWriter(tmp, false, new UTF8Encoding(false), 1 << 20))
                using (var w = new JsonTextWriter(sw) { Formatting = Formatting.None, FloatFormatHandling = FloatFormatHandling.DefaultValue })
                {
                    w.WriteStartObject();
                    w.WritePropertyName("world"); w.WriteValue(world);
                    w.WritePropertyName("generated"); w.WriteValue(DateTime.UtcNow.ToString("o"));
                    w.WritePropertyName("sources"); w.WriteStartArray(); w.WriteValue(Path.GetFileName(game)); foreach (var m in mods) w.WriteValue(Path.GetFileName(m)); w.WriteEndArray();

                    var used = new HashSet<ulong>();

                    // --- routes
                    w.WritePropertyName("roads"); w.WriteStartArray();
                    foreach (var r in mapper.Roads)
                    {
                        if (WorldOf(r) != world || r.RoadLook == null) continue;
                        var sn = r.GetStartNode(); var en = r.GetEndNode();
                        if (sn == null || en == null) { st.badRoads++; continue; }
                        used.Add(sn.Uid); used.Add(en.Uid);
                        w.WriteStartObject();
                        W(w, "u", Hex(r.Uid)); W(w, "s", Hex(sn.Uid)); W(w, "e", Hex(en.Uid));
                        W(w, "look", ScsToken.TokenToString(r.RoadLook.Token));
                        w.WritePropertyName("ll"); w.WriteStartArray(); foreach (var l in r.RoadLook.LanesLeft) w.WriteValue(l.Trim()); w.WriteEndArray();
                        w.WritePropertyName("lr"); w.WriteStartArray(); foreach (var l in r.RoadLook.LanesRight) w.WriteValue(l.Trim()); w.WriteEndArray();
                        W(w, "off", Math.Round(r.RoadLook.Offset, 2));
                        if (r.IsSecret) W(w, "secret", 1);
                        if (r.DlcGuard != 0) W(w, "g", (int) r.DlcGuard);
                        w.WritePropertyName("pts"); Pts(w, RoadCurve(sn, en));
                        w.WriteEndObject();
                        st.roads++;
                    }
                    w.WriteEndArray();

                    // --- prefabs (carrefours, dépôts, stations...)
                    w.WritePropertyName("prefabs"); w.WriteStartArray();
                    foreach (var p in mapper.Prefabs)
                    {
                        if (WorldOf(p) != world || p.Prefab == null || p.Prefab.PrefabNodes == null || p.Nodes.Count == 0) continue;
                        var origin = mapper.GetNodeByUid(p.Nodes[0]);
                        if (origin == null) { st.badPrefabs++; continue; }
                        if (!ppdCache.TryGetValue(p.Prefab.FilePath, out var ppd)) ppdCache[p.Prefab.FilePath] = ppd = Ppd.Load(p.Prefab.FilePath);
                        var n = p.Prefab.PrefabNodes.Count;
                        if (p.Origin >= n) { st.badPrefabs++; continue; }
                        var pn = p.Prefab.PrefabNodes[p.Origin];
                        var rot = (float) (origin.Rotation - Math.PI - Math.Atan2(pn.RotZ, pn.RotX) + Math.PI / 2);
                        var sx = origin.X - pn.X; var sz = origin.Z - pn.Z;
                        Func<float, float, (double, double)> tf = (x, z) => { var q = RenderHelper.RotatePoint(sx + x, sz + z, rot, origin.X, origin.Z); return (q.X, q.Y); };
                        Func<double, double, (double, double)> td = (dx, dz) => (dx * Math.Cos(rot) - dz * Math.Sin(rot), dx * Math.Sin(rot) + dz * Math.Cos(rot));

                        // nœud monde de chaque nœud du prefab
                        var worldUid = new ulong[n];
                        for (var k = 0; k < n; k++)
                        {
                            var idx = ((k - p.Origin) % n + n) % n;
                            worldUid[k] = idx < p.Nodes.Count ? p.Nodes[idx] : 0;
                        }
                        // contrôle : position transformée du nœud du prefab vs nœud monde
                        double maxErr = 0;
                        for (var k = 0; k < n; k++)
                        {
                            var nd = mapper.GetNodeByUid(worldUid[k]);
                            if (nd == null) continue;
                            var (x, z) = tf(p.Prefab.PrefabNodes[k].X, p.Prefab.PrefabNodes[k].Z);
                            maxErr = Math.Max(maxErr, Math.Sqrt((x - nd.X) * (x - nd.X) + (z - nd.Z) * (z - nd.Z)));
                        }
                        if (maxErr > 2) st.prefabNodeMismatch++;
                        foreach (var u in worldUid) if (u != 0) used.Add(u);

                        w.WriteStartObject();
                        W(w, "u", Hex(p.Uid));
                        W(w, "path", p.Prefab.FilePath);
                        if (!string.IsNullOrEmpty(p.Prefab.Category)) W(w, "cat", p.Prefab.Category);
                        if (p.IsSecret) W(w, "secret", 1);
                        if (p.DlcGuard != 0) W(w, "g", (int) p.DlcGuard);
                        if (maxErr > 2) W(w, "nodeErr", Math.Round(maxErr, 1));
                        w.WritePropertyName("nodes"); w.WriteStartArray(); foreach (var u in worldUid) w.WriteValue(u == 0 ? "" : Hex(u)); w.WriteEndArray();
                        var (cx, cz) = tf(0, 0);
                        W(w, "x", Math.Round(cx, 1)); W(w, "z", Math.Round(cz, 1));

                        // trajets internes entre nœuds (courbes de navigation enchaînées)
                        if (ppd != null && ppd.Curves.Count > 0)
                        {
                            w.WritePropertyName("nav"); w.WriteStartArray();
                            foreach (var path in ppd.Paths())
                            {
                                var pts = new List<double>();
                                foreach (var ci in path.curves)
                                {
                                    var c = ppd.Curves[ci];
                                    var (d0x, d0z) = td(c.sdx, c.sdz); var (d1x, d1z) = td(c.edx, c.edz);
                                    var (p0x, p0z) = tf(c.sx, c.sz); var (p1x, p1z) = tf(c.ex, c.ez);
                                    Hermite(pts, p0x, p0z, d0x, d0z, p1x, p1z, d1x, d1z, pts.Count > 0);
                                }
                                w.WriteStartObject();
                                W(w, "a", path.from); W(w, "b", path.to); W(w, "len", Math.Round(path.len, 1));
                                if (path.flags != 0) W(w, "f", path.flags);
                                if (path.rule != null) W(w, "rule", path.rule);
                                w.WritePropertyName("pts"); Pts(w, pts);
                                w.WritePropertyName("c"); w.WriteStartArray(); foreach (var ci in path.curves) w.WriteValue(ci); w.WriteEndArray();
                                w.WriteEndObject();
                                st.navPaths++;
                            }
                            w.WriteEndArray();
                            // toutes les courbes de navigation (une par voie) : [drapeaux, x0, z0, x1, z1, ...] ; leur réunion
                            // est la chaussée exacte du prefab (rendu de la carte)
                            w.WritePropertyName("cv"); w.WriteStartArray();
                            foreach (var c in ppd.Curves)
                            {
                                var cp = new List<double>();
                                var (d0x, d0z) = td(c.sdx, c.sdz); var (d1x, d1z) = td(c.edx, c.edz);
                                var (p0x, p0z) = tf(c.sx, c.sz); var (p1x, p1z) = tf(c.ex, c.ez);
                                Hermite(cp, p0x, p0z, d0x, d0z, p1x, p1z, d1x, d1z, false);
                                w.WriteStartArray(); w.WriteValue(c.flags); foreach (var v in cp) w.WriteValue(Math.Round(v, 2)); w.WriteEndArray();
                            }
                            w.WriteEndArray();
                            w.WritePropertyName("io"); w.WriteStartArray();
                            for (var k = 0; k < n; k++) { w.WriteStartArray(); w.WriteValue(ppd.Nodes.Count > k ? ppd.Nodes[k].inLanes : 0); w.WriteValue(ppd.Nodes.Count > k ? ppd.Nodes[k].outLanes : 0); w.WriteEndArray(); }
                            w.WriteEndArray();
                        }

                        // dessin : polygones (zones) et quadrilatères de route, comme le rendu de ts-map
                        w.WritePropertyName("polys"); w.WriteStartArray();
                        foreach (var poly in PrefabPolys(p, tf)) { w.WriteStartArray(); w.WriteValue(poly.color); w.WriteValue(poly.z); foreach (var v in poly.pts) w.WriteValue(Math.Round(v, 1)); w.WriteEndArray(); }
                        w.WriteEndArray();

                        // points de carte du prefab (comme la carte du jeu) : [x, z, voies (-1 contour de zone, -2 auto), décalage,
                        // couleurs (1 dessus, 2 clair, 4 sombre, 8 vert), caché, nœud de contrôle, n voisins, voisins...] à plat
                        w.WritePropertyName("mp"); w.WriteStartArray();
                        foreach (var mp in p.Prefab.MapPoints)
                        {
                            var (mx, mz) = tf(mp.X, mp.Z);
                            w.WriteValue(Math.Round(mx, 2)); w.WriteValue(Math.Round(mz, 2));
                            var lc = mp.LaneCount;
                            if (lc == -2 && mp.ControlNodeIndex >= 0 && mp.ControlNodeIndex < p.Prefab.PrefabNodes.Count) lc = -(10 + p.Prefab.PrefabNodes[mp.ControlNodeIndex].LaneCount);
                            w.WriteValue(lc); w.WriteValue(mp.LaneOffset); w.WriteValue((int) mp.PrefabColorFlags); w.WriteValue(mp.Hidden ? 1 : 0); w.WriteValue((int) mp.ControlNodeIndex);
                            w.WriteValue(mp.Neighbours.Count); foreach (var nb in mp.Neighbours) w.WriteValue(nb);
                        }
                        w.WriteEndArray();

                        // points remarquables (services, stations, parkings...)
                        var spawns = p.Prefab.SpawnPoints.Where(s => s.Type == TsSpawnPointType.GasPos || s.Type == TsSpawnPointType.ServicePos || s.Type == TsSpawnPointType.CompanyPos || s.Type == TsSpawnPointType.Parking || s.Type == TsSpawnPointType.TruckDealerPos || s.Type == TsSpawnPointType.GaragePos || s.Type == TsSpawnPointType.WeightStationPos || s.Type == TsSpawnPointType.BuyPos || s.Type == TsSpawnPointType.RecruitmentPos || s.Type == TsSpawnPointType.Hotel || s.Type == TsSpawnPointType.TruckStopPos).ToList();
                        // parkings du prefab (déclencheur « hud_parking », comme la carte du jeu) : type 100
                        var parkTok = ScsToken.StringToToken("hud_parking");
                        var parks = (p.Prefab.TriggerPoints ?? new List<TsTriggerPoint>()).Where(t => t.TriggerActionToken == parkTok).GroupBy(t => t.TriggerId).Select(g => g.First()).ToList();
                        if (spawns.Count > 0 || parks.Count > 0)
                        {
                            w.WritePropertyName("spawn"); w.WriteStartArray();
                            foreach (var s in spawns) { var (x, z) = tf(s.X, s.Z); w.WriteStartArray(); w.WriteValue((int) s.Type); w.WriteValue(Math.Round(x, 1)); w.WriteValue(Math.Round(z, 1)); w.WriteEndArray(); }
                            foreach (var t in parks) { var (x, z) = tf(t.X, t.Z); w.WriteStartArray(); w.WriteValue(100); w.WriteValue(Math.Round(x, 1)); w.WriteValue(Math.Round(z, 1)); w.WriteEndArray(); }
                            w.WriteEndArray();
                        }
                        w.WriteEndObject();
                        st.prefabs++;
                    }
                    w.WriteEndArray();

                    // --- nœuds utilisés (position, items avant/arrière)
                    w.WritePropertyName("nodes"); w.WriteStartObject();
                    foreach (var u in used)
                    {
                        var nd = mapper.GetNodeByUid(u);
                        if (nd == null) continue;
                        w.WritePropertyName(Hex(u)); w.WriteStartArray();
                        w.WriteValue(Math.Round(nd.X, 2)); w.WriteValue(Math.Round(nd.Z, 2)); w.WriteValue(Math.Round(nd.Y, 1));
                        w.WriteValue(Hex(nd.BackwardItemUid)); w.WriteValue(Hex(nd.ForwardItemUid));
                        w.WriteValue(Math.Round(nd.Rotation, 4));
                        w.WriteEndArray();
                        st.nodes++;
                    }
                    w.WriteEndObject();

                    // --- zones de carte
                    w.WritePropertyName("areas"); w.WriteStartArray();
                    foreach (var a in mapper.MapAreas)
                    {
                        if (WorldOf(a) != world) continue;
                        var pts = new List<double>();
                        foreach (var u in a.NodeUids) { var nd = mapper.GetNodeByUid(u); if (nd != null) { pts.Add(nd.X); pts.Add(nd.Z); } }
                        if (pts.Count < 6) continue;
                        w.WriteStartArray(); w.WriteValue((int) a.ColorIndex); w.WriteValue(a.DrawOver ? 1 : 0); w.WriteValue(a.IsSecret ? 1 : 0);
                        foreach (var v in pts) w.WriteValue(Math.Round(v, 1));
                        w.WriteEndArray();
                        st.areas++;
                    }
                    w.WriteEndArray();

                    // --- villes
                    w.WritePropertyName("cities"); w.WriteStartArray();
                    foreach (var c in mapper.Cities)
                    {
                        if (WorldOf(c) != world || c.City == null) continue;
                        var nd = mapper.GetNodeByUid(c.NodeUid);
                        var name = (c.City.LocalizationToken != null ? mapper.Localization.GetLocaleValue(c.City.LocalizationToken, locale) : null) ?? c.City.Name;
                        cityNames[c.City.Token] = name;
                        var country = c.City.Country != null ? mapper.GetCountryByTokenName(c.City.Country) : null;
                        w.WriteStartObject();
                        W(w, "id", ScsToken.TokenToString(c.City.Token));
                        W(w, "name", name ?? "");
                        if (c.City.Name != null && c.City.Name != name) W(w, "name0", c.City.Name);
                        if (c.City.Country != null) W(w, "country", c.City.Country);
                        if (country != null) W(w, "countryName", mapper.Localization.GetLocaleValue(country.LocalizationToken, locale) ?? country.Name);
                        W(w, "x", Math.Round(c.X, 1)); W(w, "z", Math.Round(c.Z, 1));
                        W(w, "w", Math.Round(c.Width, 1)); W(w, "h", Math.Round(c.Height, 1));
                        if (nd != null) { W(w, "nx", Math.Round(nd.X, 1)); W(w, "nz", Math.Round(nd.Z, 1)); }
                        w.WriteEndObject();
                        st.cities++;
                    }
                    w.WriteEndArray();

                    // --- sociétés (dépôts)
                    w.WritePropertyName("companies"); w.WriteStartArray();
                    var prefabByUid = mapper.Prefabs.ToDictionary(x => x.Uid, x => x);
                    foreach (var c in companies)
                    {
                        if (WorldOf(c) != world) continue;
                        var tok = ScsToken.TokenToString(c.CompanyToken);
                        var city = ScsToken.TokenToString(c.CityToken);
                        double x = c.X, z = c.Z;
                        var nd = c.Nodes != null && c.Nodes.Count > 0 ? mapper.GetNodeByUid(c.Nodes[0]) : null;
                        if (nd != null) { x = nd.X; z = nd.Z; }
                        if (prefabByUid.TryGetValue(c.PrefabUid, out var pf) && pf.Prefab?.PrefabNodes != null && pf.Nodes.Count > 0)
                        {
                            var sp = pf.Prefab.SpawnPoints.FirstOrDefault(s => s.Type == TsSpawnPointType.CompanyPos);
                            var on = mapper.GetNodeByUid(pf.Nodes[0]);
                            if (sp != null && on != null && pf.Origin < pf.Prefab.PrefabNodes.Count)
                            {
                                var pn = pf.Prefab.PrefabNodes[pf.Origin];
                                var rot = (float) (on.Rotation - Math.PI - Math.Atan2(pn.RotZ, pn.RotX) + Math.PI / 2);
                                var q = RenderHelper.RotatePoint(on.X - pn.X + sp.X, on.Z - pn.Z + sp.Z, rot, on.X, on.Z);
                                x = q.X; z = q.Y;
                            }
                        }
                        w.WriteStartObject();
                        W(w, "company", tok); W(w, "city", city);
                        W(w, "x", Math.Round(x, 1)); W(w, "z", Math.Round(z, 1));
                        if (nd != null) { W(w, "nx", Math.Round(nd.X, 1)); W(w, "nz", Math.Round(nd.Z, 1)); }
                        W(w, "prefab", Hex(c.PrefabUid));
                        w.WriteEndObject();
                        st.companies++;
                    }
                    w.WriteEndArray();

                    // --- ports et liaisons (ferries, trains)
                    w.WritePropertyName("ports"); w.WriteStartArray();
                    foreach (var f in mapper.FerryConnections)
                    {
                        if (WorldOf(f) != world) continue;
                        var nd = f.Nodes != null && f.Nodes.Count > 0 ? mapper.GetNodeByUid(f.Nodes[0]) : null;
                        w.WriteStartObject();
                        W(w, "id", ScsToken.TokenToString(f.FerryPortId));
                        W(w, "x", Math.Round(nd?.X ?? f.X, 1)); W(w, "z", Math.Round(nd?.Z ?? f.Z, 1));
                        if (FerryTrainField != null && (bool) FerryTrainField.GetValue(f)) W(w, "train", 1);
                        w.WriteEndObject();
                    }
                    w.WriteEndArray();
                    w.WritePropertyName("ferries"); w.WriteStartArray();
                    foreach (var conn in (List<TsFerryConnection>) FerryConnField.GetValue(mapper))
                    {
                        w.WriteStartObject();
                        W(w, "a", ScsToken.TokenToString(conn.StartPortToken)); W(w, "b", ScsToken.TokenToString(conn.EndPortToken));
                        w.WritePropertyName("pts"); w.WriteStartArray();
                        foreach (var q in conn.Connections) { w.WriteValue(Math.Round(q.X, 1)); w.WriteValue(Math.Round(q.Z, 1)); }
                        w.WriteEndArray();
                        w.WriteEndObject();
                    }
                    w.WriteEndArray();

                    // --- overlays de la carte du jeu (sans images) : numéros de route, parkings, points de vue...
                    //     [nom, type (0 route, 1 société, 2 carte, 3 arrêt de bus, -1 autre), x, z, zoom, secret]
                    w.WritePropertyName("overlays"); w.WriteStartArray();
                    foreach (var o in TsMap.Map.Overlays.MapOverlayManager.Recorded)
                    {
                        if (o.Item == null || WorldOf(o.Item) != world) continue;
                        w.WriteStartArray(); w.WriteValue(o.Name); w.WriteValue((int) o.Type); w.WriteValue(Math.Round(o.X, 1)); w.WriteValue(Math.Round(o.Z, 1)); w.WriteValue((int) o.Zoom); w.WriteValue(o.Secret ? 1 : 0); w.WriteEndArray();
                        st.overlays++;
                    }
                    w.WriteEndArray();

                    w.WritePropertyName("companyNames"); w.WriteStartObject();
                    foreach (var kv in companyNames) { w.WritePropertyName(kv.Key); w.WriteValue(kv.Value); }
                    w.WriteEndObject();
                    w.WritePropertyName("stats"); w.WriteStartObject();
                    foreach (var fi in typeof(Stats).GetFields()) { w.WritePropertyName(fi.Name); w.WriteValue((int) fi.GetValue(st)); }
                    w.WriteEndObject();
                    w.WriteEndObject();
                }
                if (File.Exists(file)) File.Delete(file);
                File.Move(tmp, file);
                var line = $"{world}: {st.roads} routes, {st.prefabs} prefabs ({st.navPaths} trajets internes, {st.prefabNodeMismatch} décalés), {st.nodes} nœuds, {st.areas} zones, {st.cities} villes, {st.companies} sociétés -> {file} ({new FileInfo(file).Length / 1048576.0:F1} Mo)";
                Log(line);
                summary.Add(line);
            }
            Log($"Terminé en {(DateTime.Now - t0).TotalSeconds:F0} s");
            Console.SetOut(stdout);
            foreach (var s in summary) Console.WriteLine(s);
            return 0;
        }

        class Stats { public int roads, prefabs, navPaths, nodes, areas, cities, companies, overlays, badRoads, badPrefabs, prefabNodeMismatch; }

        // Inventaire d'archives de mods (voir en tête). Le système de fichiers de ts-map est un singleton : il est
        // vidé entre deux archives pour attribuer chaque fichier à la sienne.
        static int Probe(List<string> mods)
        {
            var stdout = Console.Out;
            Console.SetOut(TextWriter.Null);
            var res = new List<Dictionary<string, object>>();
            foreach (var m in mods)
            {
                var fs = UberFileSystem.Instance;
                fs.Files.Clear(); fs.Directories.Clear();
                var o = new Dictionary<string, object> { ["path"] = m };
                bool ok;
                try { ok = fs.AddSourceFile(m); } catch (Exception e) { ok = false; o["error"] = e.Message; }
                o["ok"] = ok;
                var mbd = new List<string>();
                var sectors = new SortedDictionary<string, int>();
                var defs = new List<string>();
                if (ok)
                {
                    var map = fs.GetDirectory("map");
                    if (map != null)
                    {
                        foreach (var f in map.GetFilesByExtension("", ".mbd")) mbd.Add(Path.GetFileNameWithoutExtension(f));
                        foreach (var d in map.GetSubDirectoryNames().Distinct())
                        {
                            var sd = fs.GetDirectory($"map/{d}");
                            var n = sd?.GetFilesByExtension("", ".base").Count ?? 0;
                            if (n > 0) sectors[d] = n;
                        }
                    }
                    var def = fs.GetDirectory("def");
                    if (def != null)
                    {
                        var sub = def.GetSubDirectoryNames();
                        var files = def.GetFiles();
                        if (sub.Contains("world")) defs.Add("world");
                        if (sub.Contains("company")) defs.Add("company");
                        if (sub.Contains("ferry") || files.Any(f => f.StartsWith("ferry"))) defs.Add("ferry");
                        if (files.Any(f => f.StartsWith("city"))) defs.Add("city");
                        if (files.Any(f => f.StartsWith("country"))) defs.Add("country");
                    }
                }
                o["mbd"] = mbd; o["sectors"] = sectors; o["def"] = defs;
                res.Add(o);
            }
            stdout.WriteLine(JsonConvert.SerializeObject(res));
            stdout.Flush();
            return 0;
        }

        static void W(JsonWriter w, string k, object v) { w.WritePropertyName(k); w.WriteValue(v); }
        static string Hex(ulong u) => u.ToString("x");
        static void Pts(JsonWriter w, List<double> pts)
        {
            w.WriteStartArray();
            foreach (var v in pts) w.WriteValue(Math.Round(v, 2));
            w.WriteEndArray();
        }

        // Courbe d'une route : Hermite entre les deux nœuds (même calcul que le rendu de ts-map)
        static List<double> RoadCurve(TsNode sn, TsNode en)
        {
            double sx = sn.X, sz = sn.Z, ex = en.X, ez = en.Z;
            var radius = Math.Sqrt((sx - ex) * (sx - ex) + (sz - ez) * (sz - ez));
            var tanSx = Math.Cos(-(Math.PI * 0.5f - sn.Rotation)) * radius;
            var tanEx = Math.Cos(-(Math.PI * 0.5f - en.Rotation)) * radius;
            var tanSz = Math.Sin(-(Math.PI * 0.5f - sn.Rotation)) * radius;
            var tanEz = Math.Sin(-(Math.PI * 0.5f - en.Rotation)) * radius;
            var n = (int) Math.Max(2, Math.Min(48, Math.Ceiling(radius / 8) + 1));
            var pts = new List<double>(n * 2);
            for (var i = 0; i < n; i++)
            {
                var s = i / (float) (n - 1);
                pts.Add(TsRoadLook.Hermite(s, (float) sx, (float) ex, tanSx, tanEx));
                pts.Add(TsRoadLook.Hermite(s, (float) sz, (float) ez, tanSz, tanEz));
            }
            return pts;
        }

        // Courbe de navigation : Hermite cubique, tangentes unitaires * longueur de corde
        static void Hermite(List<double> pts, double p0x, double p0z, double d0x, double d0z, double p1x, double p1z, double d1x, double d1z, bool skipFirst)
        {
            var L = Math.Sqrt((p1x - p0x) * (p1x - p0x) + (p1z - p0z) * (p1z - p0z));
            var n = (int) Math.Max(2, Math.Min(24, Math.Ceiling(L / 3) + 1));
            for (var i = skipFirst ? 1 : 0; i < n; i++)
            {
                var s = i / (double) (n - 1);
                var s2 = s * s; var s3 = s2 * s;
                var h1 = 2 * s3 - 3 * s2 + 1; var h2 = -2 * s3 + 3 * s2; var h3 = s3 - 2 * s2 + s; var h4 = s3 - s2;
                pts.Add(h1 * p0x + h2 * p1x + (h3 * d0x + h4 * d1x) * L);
                pts.Add(h1 * p0z + h2 * p1z + (h3 * d0z + h4 * d1z) * L);
            }
        }

        // Polygones de dessin d'un prefab (reprend la logique du rendu de ts-map, MIT)
        // couleur : 0 route, 1 clair, 2 sombre, 3 vert ; z : ordre de dessin
        static IEnumerable<(int color, int z, List<double> pts)> PrefabPolys(TsPrefabItem item, Func<float, float, (double, double)> tf)
        {
            var prefab = item.Prefab;
            var drawn = new HashSet<int>();
            for (var i = 0; i < prefab.MapPoints.Count; i++)
            {
                var mp = prefab.MapPoints[i];
                drawn.Add(i);
                if (mp.LaneCount == -1)
                {
                    var poly = new Dictionary<int, (double, double)>();
                    var order = new List<int>();
                    var next = i;
                    do
                    {
                        if (prefab.MapPoints[next].Neighbours.Count == 0) break;
                        foreach (var nb in prefab.MapPoints[next].Neighbours)
                        {
                            if (!poly.ContainsKey(nb))
                            {
                                next = nb;
                                poly.Add(nb, tf(prefab.MapPoints[nb].X, prefab.MapPoints[nb].Z));
                                order.Add(nb);
                                break;
                            }
                            next = -1;
                        }
                    } while (next != -1);
                    if (poly.Count < 3) continue;
                    var vf = prefab.MapPoints[order[0]].PrefabColorFlags;
                    var over = (vf & 1) != 0;
                    int color = 1, z = over ? 10 : 0;
                    if ((vf & 2) != 0) color = 1;
                    else if ((vf & 4) != 0) { color = 2; z = over ? 11 : 1; }
                    else if ((vf & 8) != 0) { color = 3; z = over ? 12 : 2; }
                    var pts = new List<double>();
                    foreach (var k in order) { pts.Add(poly[k].Item1); pts.Add(poly[k].Item2); }
                    yield return (color, z, pts);
                    continue;
                }
                var lc = mp.LaneCount;
                if (lc == -2 && i < prefab.PrefabNodes.Count && mp.ControlNodeIndex != -1) lc = prefab.PrefabNodes[mp.ControlNodeIndex].LaneCount;
                foreach (var nbi in mp.Neighbours)
                {
                    if (drawn.Contains(nbi) || nbi < 0 || nbi >= prefab.MapPoints.Count) continue;
                    var nb = prefab.MapPoints[nbi];
                    if ((mp.Hidden || nb.Hidden) && prefab.PrefabNodes.Count + 1 < prefab.MapPoints.Count) continue;
                    var yaw = Math.Atan2(nb.Z - mp.Z, nb.X - mp.X);
                    var nlc = nb.LaneCount;
                    if (nlc == -2 && nbi < prefab.PrefabNodes.Count && nb.ControlNodeIndex != -1) nlc = prefab.PrefabNodes[nb.ControlNodeIndex].LaneCount;
                    var a = lc; var b = nlc;
                    if (a == -2 && b != -2) a = b; else if (b == -2 && a != -2) b = a; else if (a == -2 && b == -2) a = b = 1;
                    var w1 = (TsMap.Common.Consts.LaneWidth * a + mp.LaneOffset) / 2f;
                    var w2 = (TsMap.Common.Consts.LaneWidth * b + nb.LaneOffset) / 2f;
                    var w3 = (TsMap.Common.Consts.LaneWidth * b + mp.LaneOffset) / 2f;
                    var pts = new List<double>();
                    void Add(float x, float zz) { var q = tf(x, zz); pts.Add(q.Item1); pts.Add(q.Item2); }
                    var c1 = RenderHelper.GetCornerCoords(mp.X, mp.Z, w1, yaw + Math.PI / 2); Add(c1.X, c1.Y);
                    var c2 = RenderHelper.GetCornerCoords(nb.X, nb.Z, w2, yaw + Math.PI / 2); Add(c2.X, c2.Y);
                    var c3 = RenderHelper.GetCornerCoords(nb.X, nb.Z, w3, yaw - Math.PI / 2); Add(c3.X, c3.Y);
                    var c4 = RenderHelper.GetCornerCoords(mp.X, mp.Z, w1, yaw - Math.PI / 2); Add(c4.X, c4.Y);
                    yield return (0, (mp.PrefabColorFlags & 1) != 0 ? 13 : 3, pts);
                }
            }
        }

        // Noms des sociétés : def/company/*.sii|sui (company_permanent : company.permanent.<jeton> { name: "..." })
        static Dictionary<string, string> ReadCompanyNames()
        {
            var res = new Dictionary<string, string>();
            var dir = UberFileSystem.Instance.GetDirectory("def/company");
            if (dir == null) return res;
            var re = new Regex(@"company\.permanent\.(\w+)\s*\{(.*?)\}", RegexOptions.Singleline);
            var nameRe = new Regex(@"\bname\s*:\s*""([^""]*)""");
            foreach (var f in dir.GetFilesByExtension("def/company", ".sii", ".sui"))
            {
                var file = UberFileSystem.Instance.GetFile(f);
                if (file == null) continue;
                var txt = Encoding.UTF8.GetString(file.Entry.Read());
                foreach (Match m in re.Matches(txt))
                {
                    var nm = nameRe.Match(m.Groups[2].Value);
                    if (nm.Success) res[m.Groups[1].Value] = nm.Groups[1].Value;
                }
            }
            return res;
        }
    }

    // Lecture minimale d'un descripteur de prefab (.ppd, version 0x15+), pour les courbes de navigation.
    // Structure : ts-map/docs/structures/ppd-template.bt et SCS Blender Tools.
    internal class Ppd
    {
        public class Node { public float x, z; public int inLanes, outLanes; public List<int> inn = new List<int>(), outt = new List<int>(); }
        public class Curve { public float sx, sz, ex, ez; public double sdx, sdz, edx, edz, len; public uint flags; public List<int> next = new List<int>(); public string rule; }
        public readonly List<Node> Nodes = new List<Node>();
        public readonly List<Curve> Curves = new List<Curve>();

        public static Ppd Load(string path)
        {
            try
            {
                var f = UberFileSystem.Instance.GetFile(path);
                if (f == null) return null;
                var b = f.Entry.Read();
                if (b.Length < 96) return null;
                var version = BitConverter.ToUInt32(b, 0);
                if (version < 0x15) return null;
                var p = new Ppd();
                var numNodes = BitConverter.ToInt32(b, 4);
                var numCurves = BitConverter.ToInt32(b, 8);
                // en-tête : version + 11 compteurs (0x30), puis 12 pointeurs
                var nodeOff = BitConverter.ToInt32(b, 0x30);
                var curveOff = BitConverter.ToInt32(b, 0x34);
                for (var i = 0; i < numNodes; i++)
                {
                    var o = nodeOff + i * 104;
                    var n = new Node { x = BitConverter.ToSingle(b, o + 16), z = BitConverter.ToSingle(b, o + 24) };
                    for (var j = 0; j < 8; j++) { var v = BitConverter.ToInt32(b, o + 40 + 4 * j); if (v != -1) { n.inLanes++; n.inn.Add(v); } }
                    for (var j = 0; j < 8; j++) { var v = BitConverter.ToInt32(b, o + 72 + 4 * j); if (v != -1) { n.outLanes++; n.outt.Add(v); } }
                    p.Nodes.Add(n);
                }
                for (var i = 0; i < numCurves; i++)
                {
                    var o = curveOff + i * 132;
                    var c = new Curve
                    {
                        flags = BitConverter.ToUInt32(b, o + 8),
                        sx = BitConverter.ToSingle(b, o + 16), sz = BitConverter.ToSingle(b, o + 24),
                        ex = BitConverter.ToSingle(b, o + 28), ez = BitConverter.ToSingle(b, o + 36),
                    };
                    (c.sdx, c.sdz) = Fwd(b, o + 40);
                    (c.edx, c.edz) = Fwd(b, o + 56);
                    c.len = BitConverter.ToSingle(b, o + 72);
                    var countNext = BitConverter.ToInt32(b, o + 108);
                    for (var j = 0; j < Math.Min(4, countNext); j++) c.next.Add(BitConverter.ToInt32(b, o + 76 + 4 * j));
                    var rule = BitConverter.ToUInt64(b, o + 120);
                    if (rule != 0) c.rule = ScsToken.TokenToString(rule);
                    p.Curves.Add(c);
                }
                return p;
            }
            catch (Exception e)
            {
                Console.Error.WriteLine($"ppd illisible {path}: {e.Message}");
                return null;
            }
        }

        // direction « avant » (-z local) d'un quaternion (w, x, y, z)
        static (double, double) Fwd(byte[] b, int o)
        {
            double w = BitConverter.ToSingle(b, o), x = BitConverter.ToSingle(b, o + 4), y = BitConverter.ToSingle(b, o + 8), z = BitConverter.ToSingle(b, o + 12);
            var fx = -2 * (x * z + w * y);
            var fz = -(1 - 2 * (x * x + y * y));
            var l = Math.Sqrt(fx * fx + fz * fz);
            return l > 1e-6 ? (fx / l, fz / l) : (0, -1);
        }

        // Trajets internes : depuis chaque courbe d'entrée d'un nœud, on suit les courbes suivantes jusqu'à une
        // courbe de sortie d'un nœud ; on garde le plus court par couple (entrée, sortie).
        public IEnumerable<(int from, int to, double len, List<int> curves, int flags, string rule)> Paths()
        {
            var outNode = new Dictionary<int, int>();
            for (var k = 0; k < Nodes.Count; k++) foreach (var c in Nodes[k].outt) if (c >= 0 && c < Curves.Count) outNode[c] = k;
            var best = new Dictionary<(int, int), (double, List<int>, int, string)>();
            for (var a = 0; a < Nodes.Count; a++)
            {
                foreach (var c0 in Nodes[a].inn)
                {
                    if (c0 < 0 || c0 >= Curves.Count) continue;
                    // Dijkstra simple sur les courbes
                    var dist = new Dictionary<int, double> { [c0] = Curves[c0].len };
                    var prev = new Dictionary<int, int>();
                    var open = new SortedSet<(double, int)> { (Curves[c0].len, c0) };
                    while (open.Count > 0)
                    {
                        var (d, c) = open.Min; open.Remove(open.Min);
                        if (d > dist[c]) continue;
                        if (outNode.TryGetValue(c, out var bnode))
                        {
                            var key = (a, bnode);
                            if (!best.TryGetValue(key, out var cur) || d < cur.Item1)
                            {
                                var chain = new List<int>(); var x = c;
                                while (true) { chain.Add(x); if (!prev.TryGetValue(x, out x)) break; }
                                chain.Reverse();
                                var fl = 0; string rule = null;
                                foreach (var ci in chain) { fl |= (int) Curves[ci].flags; rule = rule ?? Curves[ci].rule; }
                                best[key] = (d, chain, fl, rule);
                            }
                        }
                        foreach (var nx in Curves[c].next)
                        {
                            if (nx < 0 || nx >= Curves.Count) continue;
                            var nd = d + Curves[nx].len;
                            if (!dist.TryGetValue(nx, out var od) || nd < od - 1e-6) { dist[nx] = nd; prev[nx] = c; open.Add((nd, nx)); }
                        }
                    }
                }
            }
            foreach (var kv in best) yield return (kv.Key.Item1, kv.Key.Item2, kv.Value.Item1, kv.Value.Item2, kv.Value.Item3, kv.Value.Item4);
        }
    }
}
