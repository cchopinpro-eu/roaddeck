// Fenêtre de l'installeur : une seule page (jeu, options, « Installer »), puis la progression et « Terminé ».
// Aux couleurs de RoadDeck (thème sombre et orange du lanceur, launcher\Ui.cs) ; design plat : ni ombre, ni halo, ni flou.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using RoadDeck.Launcher;

namespace RoadDeck.Setup
{
    sealed class SetupForm : Form
    {
        enum Phase { Ready, Running, Done, Failed }

        readonly Engine engine;
        readonly SetupOptions opt;
        readonly float S;
        readonly Font fTitle, fText, fBold, fSmall;
        readonly Bitmap logo;
        readonly FlatButton btnMain, btnCancel, btnBrowse;
        readonly FlatCheck chkScreen, chkGame, chkFirewall, chkVoice;
        Phase phase = Phase.Ready;
        string gameDir;
        int progress;
        string status;
        Color statusColor;

        int D(float v) => (int)Math.Round(v * S);

        public SetupForm(Engine engine, SetupOptions opt)
        {
            this.engine = engine;
            this.opt = opt;
            Icon appIcon;
            using (var s = typeof(SetupForm).Assembly.GetManifestResourceStream("RoadDeck.ico")) appIcon = new Icon(s);
            using (var g = CreateGraphics()) S = g.DpiX / 96f;
            AutoScaleMode = AutoScaleMode.None;
            Text = "Installation de RoadDeck";
            Icon = appIcon;
            BackColor = Theme.Bg;
            ForeColor = Theme.Text;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(D(580), D(484));
            DoubleBuffered = true;
            fTitle = new Font("Segoe UI Semibold", 16f);
            fText = new Font("Segoe UI", 10f);
            fBold = new Font("Segoe UI Semibold", 10f);
            fSmall = new Font("Segoe UI", 9f);
            Font = fText;
            logo = new Icon(appIcon, D(44), D(44)).ToBitmap();

            btnBrowse = Button("Choisir…", false, 452, 118, 104, 34, (s, e) => Browse());
            bool update = engine.InstalledVersion != null;
            chkScreen = Check("Carte RoadDeck sur l'écran GPS de la cabine (mod RoadDeck Screen)", 24, 200, !opt.NoScreen);
            chkGame = Check("Démarrer RoadDeck tout seul avec le jeu", 24, 234, opt.LaunchWithGame ?? engine.LaunchWithGameSetting());
            bool fwDone = engine.FirewallDone();
            chkFirewall = Check(fwDone ? "Pare-feu : téléphone déjà autorisé (cocher pour refaire les règles)" : "Autoriser le téléphone dans le pare-feu Windows (droits administrateur)", 24, 268, opt.Firewall ?? !fwDone);
            bool voice = Engine.VoicePresent();
            chkVoice = Check(voice ? "Voix de guidage déjà installée (cocher pour la vérifier)" : "Télécharger la voix de guidage française (environ 90 Mo)", 24, 302, opt.Voice ?? !voice);
            btnCancel = Button("Annuler", false, 300, 418, 116, 42, (s, e) => Close());
            btnMain = Button(update ? "Mettre à jour" : "Installer", true, 428, 418, 128, 42, (s, e) => Main());
            AcceptButton = btnMain;

            gameDir = engine.FindGame();
            if (engine.PackageError != null) { SetStatus("Paquet d'installation illisible : " + engine.PackageError, Theme.Danger); btnMain.Enabled = false; }
            else if (gameDir == null) SetStatus("Euro Truck Simulator 2 introuvable : indiquez son dossier avec « Choisir… ».", Theme.Warn);
            else if (update) SetStatus("Vos réglages, la carte générée et la voix sont gardés.", Theme.Text2);
            else SetStatus("Fermez le jeu avant d'installer : ses plugins sont verrouillés pendant qu'il tourne.", Theme.Text2);

            engine.Progress += (pct, text) => Ui(() =>
            {
                if (pct >= 0) progress = pct;
                if (text != null) { status = text + (text.EndsWith("installé") || text.EndsWith("à jour") ? "" : "…"); statusColor = Theme.Text2; }
                Invalidate();
            });
            if (opt.Capture != null) Shown += async (s, e) => { await Task.Delay(800); SaveCapture(opt.Capture); Close(); };
            if (opt.CaptureEnd != null) Shown += (s, e) => Main();
        }

        void Ui(Action a) { try { if (IsHandleCreated) BeginInvoke(a); } catch { } }

        FlatButton Button(string text, bool primary, int x, int y, int w, int h, EventHandler click)
        {
            var b = new FlatButton { Text = text, Primary = primary, Bounds = new Rectangle(D(x), D(y), D(w), D(h)), Font = primary ? fBold : fText, BackColor = Theme.Bg };
            b.Click += click;
            Controls.Add(b);
            return b;
        }

        FlatCheck Check(string text, int x, int y, bool on)
        {
            var c = new FlatCheck { Text = text, Checked = on, Bounds = new Rectangle(D(x), D(y), D(532), D(28)), Font = fText, BackColor = Theme.Bg };
            Controls.Add(c);
            return c;
        }

        void SetStatus(string text, Color color) { status = text; statusColor = color; Invalidate(); }

        // ------------------------------------------------------------------ actions
        void Browse()
        {
            using (var d = new FolderBrowserDialog { Description = "Dossier d'Euro Truck Simulator 2 (celui qui contient bin, base.scs, def.scs)", ShowNewFolderButton = false })
            {
                if (gameDir != null) d.SelectedPath = gameDir;
                if (d.ShowDialog(this) != DialogResult.OK) return;
                if (!GameLocator.IsGameDir(d.SelectedPath))
                {
                    SetStatus("Ce dossier ne contient pas le jeu (bin\\win_x64\\eurotrucks2.exe et def.scs).", Theme.Danger);
                    return;
                }
                gameDir = Path.GetFullPath(d.SelectedPath);
                SetStatus("Jeu trouvé. Cliquez sur « " + btnMain.Text + " ».", Theme.Text2);
            }
        }

        void Main()
        {
            if (phase == Phase.Done) { Finish(); return; }
            if (phase == Phase.Running) return;
            if (gameDir == null) { SetStatus("Indiquez d'abord le dossier d'Euro Truck Simulator 2 avec « Choisir… ».", Theme.Danger); return; }
            // jeu lancé : on le signale tout de suite, « Réessayer » relance la vérification
            if (Engine.GameRunning(gameDir))
            {
                Fail("Euro Truck Simulator 2 est lancé : fermez le jeu, puis cliquez sur « Réessayer ».");
                return;
            }
            var c = new Choices { Screen = chkScreen.Checked, Firewall = chkFirewall.Checked, Voice = chkVoice.Checked, LaunchWithGame = chkGame.Checked, GameDir = gameDir };
            phase = Phase.Running;
            foreach (Control x in Controls) x.Enabled = false;
            btnMain.Text = engine.InstalledVersion != null ? "Mise à jour…" : "Installation…";
            progress = 1;
            SetStatus("Préparation…", Theme.Text2);
            Task.Run(() => engine.Run(c)).ContinueWith(t => Ui(() => Finished(t.Result)));
        }

        void Finished(Result r)
        {
            foreach (Control x in Controls) x.Enabled = true;
            if (r.Code == 0)
            {
                phase = Phase.Done;
                progress = 100;
                btnCancel.Visible = false;
                btnBrowse.Visible = false;
                foreach (var ch in new[] { chkScreen, chkGame, chkFirewall, chkVoice }) ch.Enabled = false;
                btnMain.Text = "Terminé";
                SetStatus(engine.InstalledVersion != null ? "RoadDeck est à jour. « Terminé » l'ouvre." : "RoadDeck est installé. « Terminé » l'ouvre ; ensuite, raccourci « RoadDeck » sur le Bureau.", Theme.Ok);
                btnMain.Focus();
                if (opt.CaptureEnd != null) BeginInvoke((Action)(() => { SaveCapture(opt.CaptureEnd); Close(); }));
                return;
            }
            Fail(r.Message + (r.Code == 1 ? "  Journal : " + opt.Log : ""));
        }

        void Fail(string message)
        {
            phase = Phase.Failed;
            progress = 0;
            btnMain.Text = "Réessayer";
            SetStatus(message, Theme.Danger);
            if (opt.CaptureEnd != null) BeginInvoke((Action)(() => { SaveCapture(opt.CaptureEnd); Close(); }));
        }

        void Finish()
        {
            if (!opt.NoLaunch) engine.LaunchApp();
            Close();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (phase == Phase.Running && e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; return; } // pas d'installation à moitié faite
            base.OnFormClosing(e);
        }

        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int on = 1; // barre de titre sombre (Windows 10 2004+ / 11)
            try { if (DwmSetWindowAttribute(Handle, 20, ref on, 4) != 0) DwmSetWindowAttribute(Handle, 19, ref on, 4); } catch { }
        }

        // ------------------------------------------------------------------ dessin
        protected override void OnPaint(PaintEventArgs e) { base.OnPaint(e); PaintAll(e.Graphics); }

        void PaintAll(Graphics g)
        {
            g.Clear(Theme.Bg);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            const TextFormatFlags one = TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix;
            // en-tête
            g.DrawImage(logo, D(24), D(22), D(44), D(44));
            TextRenderer.DrawText(g, "RoadDeck", fTitle, new Rectangle(D(80), D(16), D(470), D(32)), Theme.Text, one);
            TextRenderer.DrawText(g, "Écran de bord et GPS pour Euro Truck Simulator 2", fSmall, new Rectangle(D(80), D(70), D(480), D(18)), Theme.Text3, one);
            string sub = engine.InstalledVersion == null
                ? "Installation" + (engine.PackageVersion != null ? " de la version " + engine.PackageVersion : "")
                : engine.InstalledVersion == engine.PackageVersion ? "Réinstallation de la version " + engine.PackageVersion
                : "Mise à jour : " + engine.InstalledVersion + " → " + (engine.PackageVersion ?? "?");
            TextRenderer.DrawText(g, sub, fText, new Rectangle(D(80), D(48), D(480), D(22)), Theme.Text2, one);

            // carte « jeu »
            Theme.Fill(g, Theme.S1, new RectangleF(D(24), D(96), D(532), D(78)), D(12));
            TextRenderer.DrawText(g, "Euro Truck Simulator 2", fSmall, new Rectangle(D(40), D(108), D(400), D(20)), Theme.Text3, one);
            TextRenderer.DrawText(g, gameDir ?? "Dossier du jeu introuvable", fBold, new Rectangle(D(40), D(130), D(400), D(24)), gameDir == null ? Theme.Warn : Theme.Text, one | TextFormatFlags.PathEllipsis);

            // progression
            var bar = new RectangleF(D(24), D(346), D(532), D(8));
            Theme.Fill(g, Theme.S3, bar, D(4));
            if (progress > 0) Theme.Fill(g, phase == Phase.Done ? Theme.Ok : Theme.Accent, new RectangleF(bar.X, bar.Y, Math.Max(bar.Height, bar.Width * Math.Min(100, progress) / 100f), bar.Height), D(4));
            TextRenderer.DrawText(g, status ?? "", fText, new Rectangle(D(24), D(362), D(532), D(44)), statusColor, TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);

            // pied : dossier d'installation
            var where = opt.Target;
            TextRenderer.DrawText(g, "Dossier : " + where, fSmall, new Rectangle(D(24), D(420), D(268), D(20)), Theme.Text3, one | TextFormatFlags.PathEllipsis);
            TextRenderer.DrawText(g, "Sans droits administrateur", fSmall, new Rectangle(D(24), D(440), D(268), D(20)), Theme.Text3, one);
        }

        void SaveCapture(string file)
        {
            try
            {
                using (var bmp = new Bitmap(ClientSize.Width, ClientSize.Height))
                {
                    using (var g = Graphics.FromImage(bmp))
                    {
                        PaintAll(g);
                        foreach (Control c in Controls)
                        {
                            if (!c.Visible) continue;
                            using (var cb = new Bitmap(c.Width, c.Height)) { c.DrawToBitmap(cb, new Rectangle(0, 0, c.Width, c.Height)); g.DrawImage(cb, c.Left, c.Top); }
                        }
                    }
                    Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(file)));
                    bmp.Save(file, ImageFormat.Png);
                }
            }
            catch (Exception ex) { try { File.WriteAllText(file + ".txt", ex.ToString()); } catch { } }
        }
    }
}
