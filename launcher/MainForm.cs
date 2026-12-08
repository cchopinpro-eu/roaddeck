// Fenêtre d'accueil du lanceur : grand QR code + adresse courte, état (serveur, jeu, plugins), actions.
// Fermer la fenêtre la range dans la zone de notification ; « Quitter RoadDeck » (menu de l'icône) arrête le serveur.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace RoadDeck.Launcher
{
    sealed class MainForm : Form
    {
        public readonly ApplicationContext Context = new ApplicationContext();
        readonly Options opt;
        readonly Settings settings;
        readonly ServerManager server;
        readonly GameInstall game;
        readonly NotifyIcon tray;
        readonly Icon appIcon;
        readonly Bitmap logo;
        readonly float S; // échelle (DPI / 96)
        readonly Font fTitle, fBig, fText, fSmall, fBold, fRow;
        readonly FlatButton btnInstall, btnOpen, btnRestart, btnStop;
        readonly FlatCheck chkStartup, chkGo, chkGame;
        readonly Timer timer;
        readonly ToolStripMenuItem miStartStop, miUpdate, miAutoUpdate;
        readonly AutoUpdater updater;

        // état lu sur le serveur
        Dictionary<string, object> conn, info;
        DateTime connAt = DateTime.MinValue, infoAt = DateTime.MinValue;
        bool polling, quitting, balloonShown;
        PartState telem = PartState.Missing, screen = PartState.Missing;
        bool gameRunning;
        DateTime gameAt = DateTime.MinValue;
        string message; Color messageColor; DateTime messageUntil;

        // liens dessinés (zones cliquables)
        readonly List<(Rectangle r, Action a)> links = new List<(Rectangle, Action)>();
        Point mouse = new Point(-1, -1);

        int D(float v) => (int)Math.Round(v * S);
        // serveur joignable (lancé par ce lanceur, ou déjà lancé ailleurs : start.bat, ancienne version...)
        bool Up => server.State == ServerState.Running || server.State == ServerState.External;

        public MainForm(Options opt)
        {
            this.opt = opt;
            settings = new Settings(opt.Port);
            server = new ServerManager(opt);
            game = new GameInstall(opt, settings);
            using (var s = typeof(MainForm).Assembly.GetManifestResourceStream("RoadDeck.ico")) appIcon = new Icon(s);

            using (var g = CreateGraphics()) S = g.DpiX / 96f;
            AutoScaleMode = AutoScaleMode.None;
            Text = opt.Port == 8080 ? "RoadDeck" : $"RoadDeck (port {opt.Port})";
            Icon = appIcon;
            BackColor = Theme.Bg;
            ForeColor = Theme.Text;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(D(880), D(572));
            DoubleBuffered = true;
            ShowInTaskbar = true;
            fTitle = new Font("Segoe UI Semibold", 15f);
            fBig = new Font("Segoe UI", 20f, FontStyle.Bold);
            fText = new Font("Segoe UI", 10f);
            fRow = new Font("Segoe UI", 10f);
            fBold = new Font("Segoe UI Semibold", 10f);
            fSmall = new Font("Segoe UI", 9f);
            Font = fText;
            logo = new Icon(appIcon, D(32), D(32)).ToBitmap();

            btnInstall = Button("Installer dans le jeu", true, 388, 432, 228, 42, (s, e) => InstallInGame());
            btnOpen = Button("Ouvrir sur ce PC", false, 628, 432, 228, 42, (s, e) => OpenUrl("/"));
            btnRestart = Button("Redémarrer", false, 388, 484, 110, 36, (s, e) => { server.Restart(); });
            btnStop = Button("Arrêter", false, 506, 484, 110, 36, (s, e) => StartStop());
            chkStartup = Check("Lancer avec Windows", 24, 530, 190, Startup.Enabled(opt), (on) => Startup.Set(opt, on));
            chkGo = Check("Lien roaddeck.digi-nord.eu/go", 222, 530, 330, Discover.Enabled(opt), (on) =>
            {
                Discover.Set(opt, on);
                Flash(on ? "Lien /go activé : le serveur redémarre" : "Lien /go désactivé : le serveur redémarre", Theme.Text2);
                if (server.State == ServerState.Running) server.Restart();
            });
            chkGame = Check("Démarrer avec le jeu", 560, 530, 190, GameLaunch.Enabled(), (on) =>
            {
                GameLaunch.Set(on);
                Flash(on ? "RoadDeck démarrera tout seul au lancement du jeu" : "RoadDeck ne démarrera plus avec le jeu", Theme.Text2);
            });
            Startup.Refresh(opt);
            GameLaunch.Register(opt);

            // mise à jour automatique (AutoUpdater.cs) : version installée seulement ; le serveur reçoit le dossier d'échange
            updater = new AutoUpdater(opt, settings, a => { try { BeginInvoke(a); } catch { } });
            if (updater.Managed) server.Env["ROADDECK_UPDATES_DIR"] = updater.Dir;

            // zone de notification
            var menu = new ContextMenuStrip { ShowImageMargin = false };
            menu.Items.Add("Afficher RoadDeck", null, (s, e) => ShowFromTray()).Font = new Font(menu.Font, FontStyle.Bold);
            menu.Items.Add("Ouvrir sur ce PC", null, (s, e) => OpenUrl("/"));
            menu.Items.Add("Aide à la connexion (QR code)", null, (s, e) => OpenUrl("/connect"));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Redémarrer le serveur", null, (s, e) => server.Restart());
            miStartStop = new ToolStripMenuItem("Arrêter le serveur", null, (s, e) => StartStop());
            menu.Items.Add(miStartStop);
            menu.Items.Add("Autoriser les téléphones (pare-feu)", null, (s, e) => AllowFirewall());
            menu.Items.Add("Ouvrir le journal", null, (s, e) => OpenLog());
            menu.Items.Add(new ToolStripSeparator());
            miUpdate = new ToolStripMenuItem("Installer la mise à jour", null, (s, e) => InstallUpdate()) { Visible = false };
            menu.Items.Add(miUpdate);
            miAutoUpdate = new ToolStripMenuItem("Installer les mises à jour automatiquement", null, (s, e) => { updater.Auto = !updater.Auto; })
            { Visible = updater.Managed, Checked = updater.Auto, ToolTipText = "Seulement quand le jeu est fermé ; réglages et données gardés" };
            menu.Items.Add(miAutoUpdate);
            if (updater.Managed) menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Quitter RoadDeck", null, (s, e) => Quit());
            menu.Opening += (s, e) => UpdateUpdateMenu();
            tray = new NotifyIcon { Icon = appIcon, Text = "RoadDeck", Visible = true, ContextMenuStrip = menu };
            tray.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) ShowFromTray(); };
            updater.Changed += UpdateUpdateMenu;
            updater.Notify += (text) => { try { tray.ShowBalloonTip(6000, "RoadDeck", text, ToolTipIcon.Info); } catch { } };
            // bulles discrètes : « RoadDeck mis à jour en x.y.z » au redémarrage après une mise à jour, échec d'une installation demandée

            server.Changed += () => { try { BeginInvoke((Action)OnServerChanged); } catch { } };
            timer = new Timer { Interval = 1000 };
            timer.Tick += (s, e) => Tick();
            timer.Start();

            if (!opt.Tray) Show();
            if (!opt.NoStart) server.Start();
            if (opt.Install) BeginInvoke((Action)InstallInGame);
            if (opt.Capture != null) Task.Delay(opt.CaptureDelay * 1000).ContinueWith(_ => BeginInvoke((Action)SaveCapture));
        }

        FlatButton Button(string text, bool primary, int x, int y, int w, int h, EventHandler click)
        {
            var b = new FlatButton { Text = text, Primary = primary, Bounds = new Rectangle(D(x), D(y), D(w), D(h)), Font = primary ? fBold : fText, BackColor = Theme.Bg };
            b.Click += click;
            Controls.Add(b);
            return b;
        }

        FlatCheck Check(string text, int x, int y, int w, bool on, Action<bool> changed)
        {
            var c = new FlatCheck { Text = text, Checked = on, Bounds = new Rectangle(D(x), D(y), D(w), D(28)), Font = fText, BackColor = Theme.Bg };
            c.CheckedChanged += (s, e) => changed(c.Checked);
            Controls.Add(c);
            return c;
        }

        // ------------------------------------------------------------------ fenêtre
        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int on = 1; // barre de titre sombre (Windows 10 2004+ / 11)
            try { if (DwmSetWindowAttribute(Handle, 20, ref on, 4) != 0) DwmSetWindowAttribute(Handle, 19, ref on, 4); } catch { }
        }

        public void ShowFromTray()
        {
            Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            BringToFront();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (e.CloseReason == CloseReason.UserClosing && !quitting)
            {
                e.Cancel = true;
                Hide();
                if (!balloonShown && settings.Get("trayHint") != "1")
                {
                    balloonShown = true;
                    settings.Set("trayHint", "1");
                    tray.ShowBalloonTip(5000, "RoadDeck continue de tourner", "Le serveur reste allumé pour le téléphone. Icône RoadDeck près de l'horloge : clic pour rouvrir, clic droit pour quitter.", ToolTipIcon.Info);
                }
                return;
            }
            if (!quitting) { quitting = true; server.Dispose(); tray.Visible = false; Context.ExitThread(); }
            base.OnFormClosing(e);
        }

        // aussi appelé par l'installeur RoadDeck-Setup.exe avant une mise à jour (Program.cs : événement Quit.<pid>)
        public void Quit()
        {
            if (quitting) return;
            quitting = true;
            Flash("Arrêt de RoadDeck…", Theme.Text2);
            tray.Text = "RoadDeck : arrêt…";
            server.Stop(() => BeginInvoke((Action)(() =>
            {
                server.Dispose();
                tray.Visible = false;
                tray.Dispose();
                Close();
                Context.ExitThread();
            })));
        }

        void StartStop()
        {
            switch (server.State)
            {
                case ServerState.Running: case ServerState.Starting: server.Stop(); break;
                case ServerState.External: server.TakeOver(); break;
                default: server.Start(); break;
            }
        }

        void OpenUrl(string path)
        {
            try { Process.Start(new ProcessStartInfo($"http://localhost:{opt.Port}{path}") { UseShellExecute = true }); } catch { }
        }

        void OpenLog()
        {
            try
            {
                if (File.Exists(server.LogFile)) Process.Start(new ProcessStartInfo("notepad.exe", "\"" + server.LogFile + "\"") { UseShellExecute = true });
                else Process.Start(new ProcessStartInfo(server.ServerDir) { UseShellExecute = true });
            }
            catch { }
        }

        void AllowFirewall()
        {
            Flash("Autorisation du pare-feu : acceptez la demande de Windows…", Theme.Text2);
            Task.Run(() =>
            {
                bool ok = Firewall.Allow(opt);
                BeginInvoke((Action)(() => Flash(ok ? "Pare-feu : téléphones autorisés (réseau privé)" : "Pare-feu non modifié (droits refusés)", ok ? Theme.Ok : Theme.Warn)));
            });
        }

        void ChooseGame()
        {
            using (var d = new FolderBrowserDialog { Description = "Dossier d'Euro Truck Simulator 2 (celui qui contient bin, base.scs, def.scs)", ShowNewFolderButton = false })
            {
                if (game.GameDir != null) d.SelectedPath = game.GameDir;
                if (d.ShowDialog(this) != DialogResult.OK) return;
                if (!GameInstall.IsGameDir(d.SelectedPath)) { Flash("Ce dossier n'est pas celui d'Euro Truck Simulator 2 (bin\\win_x64\\eurotrucks2.exe introuvable)", Theme.Danger); return; }
                game.SetGameDir(d.SelectedPath);
                gameAt = DateTime.MinValue;
                Tick();
            }
        }

        void InstallInGame()
        {
            var err = game.Install(out var copied);
            gameAt = DateTime.MinValue;
            Tick();
            if (err != null) { Flash(err, Theme.Danger); return; }
            Flash(copied.Count == 0 ? "Tout est déjà à jour dans le jeu." : $"Installé dans le jeu ({copied.Count} fichier{(copied.Count > 1 ? "s" : "")}). Au lancement, acceptez le message du SDK ; activez « RoadDeck Screen » dans les mods.", Theme.Ok);
        }

        void Flash(string text, Color c)
        {
            message = text; messageColor = c; messageUntil = DateTime.UtcNow.AddSeconds(12);
            Invalidate();
        }

        void SaveCapture()
        {
            try
            {
                using (var bmp = new Bitmap(ClientSize.Width, ClientSize.Height))
                {
                    // zone cliente seule : fond dessiné puis chaque contrôle visible
                    using (var g = Graphics.FromImage(bmp))
                    {
                        PaintAll(g);
                        foreach (Control c in Controls)
                        {
                            if (!c.Visible) continue;
                            using (var cb = new Bitmap(c.Width, c.Height)) { c.DrawToBitmap(cb, new Rectangle(0, 0, c.Width, c.Height)); g.DrawImage(cb, c.Left, c.Top); }
                        }
                    }
                    Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(opt.Capture)));
                    bmp.Save(opt.Capture, ImageFormat.Png);
                }
            }
            catch (Exception e) { File.WriteAllText(opt.Capture + ".txt", e.ToString()); }
            Quit();
        }

        // ------------------------------------------------------------------ état
        void OnServerChanged()
        {
            if (!Up) { info = null; conn = null; }
            connAt = infoAt = DateTime.MinValue;
            Tick();
        }

        // « Installer la mise à jour x.y.z » du menu de l'icône (jamais pendant que le jeu tourne : l'élément est grisé)
        void InstallUpdate()
        {
            if (updater.GameRunning) { Flash("Fermez le jeu pour installer la mise à jour.", Theme.Warn); return; }
            updater.RequestInstall();
            Flash("Mise à jour " + updater.Version + " : installation dans un instant, RoadDeck redémarre tout seul.", Theme.Text2);
        }

        void UpdateUpdateMenu()
        {
            if (miUpdate == null || quitting) return;
            miAutoUpdate.Checked = updater.Auto;
            if (!updater.Managed || !updater.Available) { miUpdate.Visible = false; return; }
            var v = updater.Version;
            miUpdate.Visible = true;
            if (updater.Installing) { miUpdate.Text = "Installation de la mise à jour " + v + "…"; miUpdate.Enabled = false; }
            else if (updater.Downloading) { miUpdate.Text = "Téléchargement de la mise à jour " + v + (updater.Progress >= 0 ? " (" + updater.Progress + " %)" : "…"); miUpdate.Enabled = false; }
            else if (updater.GameRunning) { miUpdate.Text = "Installer la mise à jour " + v + " (fermez le jeu)"; miUpdate.Enabled = false; }
            else { miUpdate.Text = (updater.Error != null ? "Réessayer la mise à jour " : "Installer la mise à jour ") + v; miUpdate.Enabled = true; }
            miUpdate.ToolTipText = updater.Error;
        }

        void Tick()
        {
            if (quitting) return;
            var now = DateTime.UtcNow;
            // seulement l'état de SON serveur (pas d'un autre RoadDeck qui occuperait le port)
            try { updater.Tick(server.State == ServerState.Running ? Obj(info, "update") : null); } catch { }
            if ((now - gameAt).TotalSeconds > 5)
            {
                gameAt = now;
                game.Refresh();
                telem = game.TelemetryState;
                screen = game.ScreenState;
                gameRunning = GameInstall.GameRunningIn(game.GameDir);
            }
            if (Up && !polling && ((now - infoAt).TotalSeconds >= 2 || (now - connAt).TotalSeconds >= 4))
            {
                polling = true;
                bool wantConn = conn == null || (now - connAt).TotalSeconds >= 4;
                Task.Run(() =>
                {
                    var js = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
                    Dictionary<string, object> i = null, c = null;
                    try { var t = Http.Get(server.BaseUrl + "/api/info", 1500); if (t != null) i = js.Deserialize<Dictionary<string, object>>(t); } catch { }
                    if (wantConn) try { var t = Http.Get(server.BaseUrl + "/api/connect", 2500); if (t != null) c = js.Deserialize<Dictionary<string, object>>(t); } catch { }
                    try
                    {
                        BeginInvoke((Action)(() =>
                        {
                            polling = false;
                            info = i; infoAt = DateTime.UtcNow;
                            if (c != null) { conn = c; connAt = DateTime.UtcNow; }
                            UpdateControls();
                            Invalidate();
                        }));
                    }
                    catch { polling = false; }
                });
            }
            UpdateControls();
            Invalidate();
        }

        void UpdateControls()
        {
            var st = server.State;
            btnStop.Text = st == ServerState.Running || st == ServerState.Starting ? "Arrêter" : st == ServerState.External ? "Prendre la main" : "Démarrer";
            miStartStop.Text = st == ServerState.Running || st == ServerState.Starting ? "Arrêter le serveur" : "Démarrer le serveur";
            btnRestart.Enabled = st == ServerState.Running || st == ServerState.Error;
            btnOpen.Enabled = st == ServerState.Running || st == ServerState.External;
            bool needs = telem == PartState.Missing || telem == PartState.Outdated || screen == PartState.Missing || screen == PartState.Outdated;
            btnInstall.Enabled = game.GameDir != null && telem != PartState.NoSource;
            btnInstall.Primary = needs || game.GameDir == null;
            btnInstall.Text = needs || game.GameDir == null ? "Installer dans le jeu" : "Réinstaller dans le jeu";
            var t = "RoadDeck : " + (st == ServerState.Running ? "en marche" : st == ServerState.Starting ? "démarrage" : st == ServerState.Error ? "erreur" : st == ServerState.External ? "déjà lancé" : "arrêté");
            var ip = Str(conn, "ipUrl");
            if (st == ServerState.Running && ip != null) t += " · " + Bare(ip);
            tray.Text = t.Length > 63 ? t.Substring(0, 63) : t;
            // nom anonyme sous lequel ce PC apparaît sur roaddeck.digi-nord.eu/go (plusieurs PC sur le même réseau)
            var goName = Str(Obj(conn, "go"), "name");
            chkGo.Text = "Lien roaddeck.digi-nord.eu/go" + (goName != null && chkGo.Checked ? " (" + goName + ")" : "");
        }

        static string Str(Dictionary<string, object> d, string k) => d != null && d.TryGetValue(k, out var v) && v is string s ? s : null;
        static Dictionary<string, object> Obj(Dictionary<string, object> d, string k) => d != null && d.TryGetValue(k, out var v) ? v as Dictionary<string, object> : null;
        static bool Bool(Dictionary<string, object> d, string k) => d != null && d.TryGetValue(k, out var v) && v is bool b && b;
        static int Int(Dictionary<string, object> d, string k) => d != null && d.TryGetValue(k, out var v) && v is int i ? i : 0;
        // C:\Games\Euro Truck Simulator 2 ; D:\…\common\Euro Truck Simulator 2
        static string ShortPath(string p)
        {
            var parts = p.TrimEnd('\\').Split('\\');
            if (parts.Length <= 3) return p;
            return parts[0] + "\\…\\" + parts[parts.Length - 1];
        }

        static string Bare(string u) => (u ?? "").Replace("http://", "").Replace("https://", "").TrimEnd('/');

        // adresse principale et secondaires (même ordre de préférence que la page /connect)
        (string main, string sub) Addresses()
        {
            if (conn == null) return (null, null);
            var ip = Bare(Str(conn, "ipUrl"));
            var go = Obj(conn, "go");
            var md = Obj(conn, "mdns");
            var name = Str(conn, "nameUrl");
            var alt = new List<string>();
            string main = null;
            if (go != null && Bool(go, "enabled") && Bool(go, "ok")) main = Bare(Str(go, "url"));
            if (md != null && Bool(md, "ok") && name != null)
            {
                if (main == null && Int(md, "heard") > 0) main = Bare(name); else alt.Add(Bare(name));
            }
            if (main == null) main = ip; else alt.Insert(0, ip);
            return (main, alt.Count > 0 ? "ou  " + string.Join("   ·   ", alt) : null);
        }

        // ------------------------------------------------------------------ dessin
        protected override void OnPaint(PaintEventArgs e) => PaintAll(e.Graphics);

        void PaintAll(Graphics g)
        {
            links.Clear();
            g.Clear(Theme.Bg);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;

            // en-tête
            g.DrawImage(logo, D(24), D(20), D(32), D(32));
            var road = TextRenderer.MeasureText(g, "Road", fTitle, Size.Empty, TextFormatFlags.NoPadding);
            TextRenderer.DrawText(g, "Road", fTitle, new Point(D(66), D(21)), Theme.Text, TextFormatFlags.NoPadding);
            TextRenderer.DrawText(g, "Deck", new Font(fTitle, FontStyle.Bold), new Point(D(66) + road.Width, D(21)), Theme.Accent, TextFormatFlags.NoPadding);
            DrawPill(g);

            // QR code
            var card = new RectangleF(D(24), D(72), D(340), D(440));
            Theme.Fill(g, Theme.S1, card, D(22));
            Theme.Stroke(g, Theme.Line, card, D(22));
            var qrBox = new RectangleF(D(44), D(92), D(300), D(300));
            DrawQr(g, qrBox);
            CenterText(g, "Scannez avec l'appareil photo du téléphone", fText, Theme.Text2, D(408));
            CenterText(g, "(sur le même Wi-Fi que ce PC)", fSmall, Theme.Text3, D(430));
            Link(g, "Aide détaillée à la connexion", fText, new Point(D(194), D(470)), () => OpenUrl("/connect"), center: true);

            // adresse
            var (main, sub) = Addresses();
            TextRenderer.DrawText(g, "Ou tapez dans le navigateur du téléphone :", fText, new Point(D(388), D(74)), Theme.Text2, TextFormatFlags.NoPadding);
            var addrBox = new RectangleF(D(388), D(98), D(468), D(58));
            Theme.Fill(g, Theme.Bg, addrBox, D(14));
            Theme.Stroke(g, Theme.Line, addrBox, D(14));
            if (main != null && Up)
            {
                TextRenderer.DrawText(g, main, fBig, new Rectangle(D(404), D(98), D(360), D(58)), Theme.Accent, TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding);
                Link(g, "Copier", fText, new Point(D(796), D(118)), () => { try { Clipboard.SetText(main); Flash("Adresse copiée : " + main, Theme.Ok); } catch { } });
            }
            else TextRenderer.DrawText(g, Up || server.State == ServerState.Starting ? "…" : "Serveur arrêté", fBig, new Rectangle(D(404), D(98), D(440), D(58)), Theme.Text3, TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding);
            if (sub != null) TextRenderer.DrawText(g, sub, fSmall, new Rectangle(D(390), D(162), D(466), D(20)), Theme.Text3, TextFormatFlags.EndEllipsis | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding);

            // état
            var box = new RectangleF(D(388), D(190), D(468), D(232));
            Theme.Fill(g, Theme.S1, box, D(18));
            Theme.Stroke(g, Theme.Line, box, D(18));
            int y = 198;
            foreach (var row in Rows()) { DrawRow(g, y, row); y += 37; }

            Link(g, "Journal", fText, new Point(D(640), D(493)), OpenLog);
            Link(g, "Pare-feu", fText, new Point(D(712), D(493)), AllowFirewall);
            TextRenderer.DrawText(g, "v" + Application.ProductVersion.Split('+')[0] + (opt.Port != 8080 ? $" · port {opt.Port}" : ""), fSmall, new Rectangle(D(600), D(530), D(256), D(28)), Theme.Text3, TextFormatFlags.Right | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);

            // message temporaire
            if (message != null && DateTime.UtcNow < messageUntil)
            {


                Theme.Fill(g, Theme.S2, new RectangleF(D(24), D(520), D(832), D(44)), D(12));
                using (var b = new SolidBrush(messageColor)) g.FillEllipse(b, D(38), D(538), D(8), D(8));
                TextRenderer.DrawText(g, message, fText, new Rectangle(D(54), D(520), D(796), D(44)), Theme.Text, TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding);


                chkStartup.Visible = chkGo.Visible = chkGame.Visible = false;
            }
            else chkStartup.Visible = chkGo.Visible = chkGame.Visible = true;
        }

        void DrawPill(Graphics g)
        {
            Color c; string t;
            switch (server.State)
            {
                case ServerState.Running: c = Theme.Ok; t = "Serveur en marche"; break;
                case ServerState.Starting: c = Theme.Warn; t = "Démarrage…"; break;
                case ServerState.External: c = Theme.Warn; t = "Déjà lancé ailleurs"; break;
                case ServerState.Error: c = Theme.Danger; t = "Serveur en erreur"; break;
                default: c = Theme.Text3; t = "Serveur arrêté"; break;
            }
            var sz = TextRenderer.MeasureText(g, t, fBold, Size.Empty, TextFormatFlags.NoPadding);
            int w = sz.Width + D(40), h = D(32);
            var r = new RectangleF(D(856) - w, D(20), w, h);
            Theme.Fill(g, Theme.S1, r, h / 2f);
            Theme.Stroke(g, Theme.Line, r, h / 2f);
            using (var b = new SolidBrush(c)) g.FillEllipse(b, r.X + D(14), r.Y + h / 2f - D(4), D(8), D(8));
            TextRenderer.DrawText(g, t, fBold, new Rectangle((int)r.X + D(28), (int)r.Y, sz.Width + D(4), h), Theme.Text, TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
        }

        void DrawQr(Graphics g, RectangleF box)
        {
            var q = Obj(conn, "qr");
            string bits = Str(q, "bits");
            int size = Int(q, "size");
            bool live = Up && bits != null && size > 0 && bits.Length == size * size;
            Theme.Fill(g, live ? Color.White : Theme.S2, box, D(18));
            if (!live)
            {
                string t = server.State == ServerState.Starting ? "Démarrage du serveur…" : server.State == ServerState.Running ? "…" : "Le QR code s'affiche\nquand le serveur tourne";
                TextRenderer.DrawText(g, t, fText, Rectangle.Round(box), Theme.Text3, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.WordBreak);
                return;
            }
            float pad = D(18);
            int m = (int)Math.Floor((box.Width - 2 * pad) / size);
            float ox = box.X + (box.Width - m * size) / 2f, oy = box.Y + (box.Height - m * size) / 2f;
            var old = g.SmoothingMode;
            g.SmoothingMode = SmoothingMode.None;
            using (var b = new SolidBrush(Theme.Bg))
                for (int r = 0; r < size; r++)
                    for (int c = 0; c < size; c++)
                        if (bits[r * size + c] == '1') g.FillRectangle(b, ox + c * m, oy + r * m, m, m);
            g.SmoothingMode = old;
        }

        void CenterText(Graphics g, string t, Font f, Color c, int y)
        {
            TextRenderer.DrawText(g, t, f, new Rectangle(D(24), y, D(340), D(22)), c, TextFormatFlags.HorizontalCenter | TextFormatFlags.NoPadding | TextFormatFlags.SingleLine);
        }

        void Link(Graphics g, string text, Font f, Point p, Action a, bool center = false)
        {
            var sz = TextRenderer.MeasureText(g, text, f, Size.Empty, TextFormatFlags.NoPadding);
            var r = new Rectangle(center ? p.X - sz.Width / 2 : p.X, p.Y, sz.Width, sz.Height);
            bool hot = r.Contains(mouse);
            using (var font = hot ? new Font(f, FontStyle.Underline) : null)
                TextRenderer.DrawText(g, text, font ?? f, r.Location, hot ? Theme.AccentHi : Theme.Accent, TextFormatFlags.NoPadding);
            links.Add((Rectangle.Inflate(r, D(4), D(4)), a));
        }

        sealed class Row { public string Label, Value, Action; public Color Dot; public Action Do; }

        IEnumerable<Row> Rows()
        {
            // serveur
            var st = server.State;
            var rs = new Row { Label = "Serveur RoadDeck" };
            switch (st)
            {
                case ServerState.Running: rs.Dot = Theme.Ok; rs.Value = "En marche · port " + opt.Port; break;
                case ServerState.Starting: rs.Dot = Theme.Warn; rs.Value = server.Detail; break;
                case ServerState.External: rs.Dot = Theme.Warn; rs.Value = "Lancé hors du lanceur"; rs.Action = "Prendre la main"; rs.Do = server.TakeOver; break;
                case ServerState.Error: rs.Dot = Theme.Danger; rs.Value = server.Detail; rs.Action = "Journal"; rs.Do = OpenLog; break;
                default: rs.Dot = Theme.Text3; rs.Value = "Arrêté"; rs.Action = "Démarrer"; rs.Do = server.Start; break;
            }
            yield return rs;

            // jeu
            var rg = new Row { Label = "Euro Truck Simulator 2" };
            if (game.GameDir != null) { rg.Dot = Theme.Ok; rg.Value = (gameRunning ? "Lancé · " : "") + ShortPath(game.GameDir); rg.Action = "Changer…"; }
            else { rg.Dot = Theme.Danger; rg.Value = "Dossier du jeu introuvable"; rg.Action = "Choisir…"; }
            rg.Do = ChooseGame;
            yield return rg;

            // données
            var rd = new Row { Label = "Données du jeu" };
            string mode = Str(info, "mode");
            if (!Up || info == null) { rd.Dot = Theme.Text3; rd.Value = "—"; }
            else if (mode == "live") { rd.Dot = Theme.Ok; rd.Value = "Reçues en direct"; }
            else if (gameRunning) { rd.Dot = Theme.Warn; rd.Value = "Jeu lancé, rien reçu : plugin installé ?"; }
            else { rd.Dot = Theme.Text3; rd.Value = "En attente du jeu (mode démo)"; }
            yield return rd;

            yield return Part("Plugin de télémétrie", telem, "indispensable");
            var sc = Part("Écran GPS de la cabine", screen, "facultatif");
            if (screen == PartState.Installed) sc.Value = "Installé · mod à activer dans le jeu";
            yield return sc;

            var rp = new Row { Label = "Appareils connectés" };
            int n = info != null && info.TryGetValue("clients", out var cv) && cv is int ci ? ci : -1;
            if (n < 0) { rp.Dot = Theme.Text3; rp.Value = "—"; }
            else { rp.Dot = n > 0 ? Theme.Ok : Theme.Text3; rp.Value = n == 0 ? "Aucun pour l'instant" : n == 1 ? "1 écran ouvert" : n + " écrans ouverts"; }
            yield return rp;
        }

        Row Part(string label, PartState s, string note)
        {
            var r = new Row { Label = label };
            switch (s)
            {
                case PartState.Installed: r.Dot = Theme.Ok; r.Value = "Installé"; break;
                case PartState.Outdated: r.Dot = Theme.Warn; r.Value = "Ancienne version : Installer dans le jeu"; break;
                case PartState.NoSource: r.Dot = Theme.Text3; r.Value = "Fichiers d'installation absents"; break;
                default: r.Dot = note == "indispensable" ? Theme.Danger : Theme.Text3; r.Value = game.GameDir == null ? "—" : "Non installé (" + note + ")"; break;
            }
            return r;
        }

        void DrawRow(Graphics g, int y, Row row)
        {
            int h = 37;
            using (var b = new SolidBrush(row.Dot)) g.FillEllipse(b, D(406), D(y + h / 2f - 4), D(8), D(8));
            TextRenderer.DrawText(g, row.Label, fBold, new Rectangle(D(424), D(y), D(164), D(h)), Theme.Text, TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding);
            int right = D(840);
            if (row.Action != null)
            {
                var sz = TextRenderer.MeasureText(g, row.Action, fText, Size.Empty, TextFormatFlags.NoPadding);
                Link(g, row.Action, fText, new Point(right - sz.Width, D(y) + (D(h) - sz.Height) / 2), row.Do);
                right -= sz.Width + D(12);
            }
            var flags = TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding | TextFormatFlags.EndEllipsis;
            TextRenderer.DrawText(g, row.Value ?? "", fRow, new Rectangle(D(592), D(y), right - D(592), D(h)), Theme.Text2, flags);
            if (y > 198) using (var p = new Pen(Theme.Line)) g.DrawLine(p, D(404), D(y), D(840), D(y));
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            bool wasHot = links.Any(l => l.r.Contains(mouse));
            mouse = e.Location;
            bool hot = links.Any(l => l.r.Contains(mouse));
            Cursor = hot ? Cursors.Hand : Cursors.Default;
            if (hot || wasHot) Invalidate();
        }

        protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); mouse = new Point(-1, -1); Cursor = Cursors.Default; Invalidate(); }

        protected override void OnMouseClick(MouseEventArgs e)
        {
            base.OnMouseClick(e);
            if (e.Button != MouseButtons.Left) return;
            foreach (var l in links.ToArray()) if (l.r.Contains(e.Location)) { l.a?.Invoke(); return; }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                timer?.Dispose();
                tray?.Dispose();
                server?.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
