// Contrôles plats de RoadDeck (sombre, orange) : bouton et case à cocher dessinés, sans ombre ni halo.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace RoadDeck.Launcher
{
    static class Theme
    {
        public static readonly Color Bg = Color.FromArgb(0x0a, 0x0b, 0x0d);
        public static readonly Color S1 = Color.FromArgb(0x15, 0x18, 0x1c);
        public static readonly Color S2 = Color.FromArgb(0x1b, 0x1f, 0x24);
        public static readonly Color S3 = Color.FromArgb(0x25, 0x2a, 0x31);
        public static readonly Color S4 = Color.FromArgb(0x31, 0x37, 0x40);
        public static readonly Color Line = Color.FromArgb(0x2a, 0x30, 0x38);
        public static readonly Color Text = Color.FromArgb(0xf4, 0xf6, 0xf8);
        public static readonly Color Text2 = Color.FromArgb(0xa4, 0xac, 0xb7);
        public static readonly Color Text3 = Color.FromArgb(0x6b, 0x73, 0x80);
        public static readonly Color Accent = Color.FromArgb(0xff, 0x8a, 0x1e);
        public static readonly Color AccentHi = Color.FromArgb(0xff, 0xa6, 0x4a);
        public static readonly Color AccentInk = Color.FromArgb(0x1f, 0x10, 0x00);
        public static readonly Color Ok = Color.FromArgb(0x30, 0xd1, 0x58);
        public static readonly Color Warn = Color.FromArgb(0xff, 0xd6, 0x0a);
        public static readonly Color Danger = Color.FromArgb(0xff, 0x45, 0x3a);

        public static GraphicsPath Round(RectangleF r, float rad)
        {
            var p = new GraphicsPath();
            float d = Math.Min(rad * 2, Math.Min(r.Width, r.Height));
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        public static void Fill(Graphics g, Color c, RectangleF r, float rad)
        {
            using (var b = new SolidBrush(c)) using (var p = Round(r, rad)) g.FillPath(b, p);
        }

        public static void Stroke(Graphics g, Color c, RectangleF r, float rad, float w = 1)
        {
            using (var pen = new Pen(c, w)) using (var p = Round(new RectangleF(r.X + w / 2, r.Y + w / 2, r.Width - w, r.Height - w), rad)) g.DrawPath(pen, p);
        }
    }

    class FlatButton : Control, IButtonControl
    {
        bool hover, down;
        public bool Primary { get; set; }
        public DialogResult DialogResult { get; set; }

        public FlatButton()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw | ControlStyles.Selectable, true);
            Cursor = Cursors.Hand;
            TabStop = true;
        }

        public void NotifyDefault(bool value) { }
        public void PerformClick() { if (Enabled) OnClick(EventArgs.Empty); }
        protected override void OnTextChanged(EventArgs e) { base.OnTextChanged(e); Invalidate(); }
        protected override void OnEnabledChanged(EventArgs e) { base.OnEnabledChanged(e); Invalidate(); }
        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = down = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { down = true; Invalidate(); base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) { down = false; Invalidate(); base.OnMouseUp(e); }
        protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
        protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }
        protected override void OnKeyUp(KeyEventArgs e) { if (e.KeyCode == Keys.Space || e.KeyCode == Keys.Enter) PerformClick(); base.OnKeyUp(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.Clear(Parent?.BackColor ?? Theme.Bg);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            Color bg, fg;
            if (!Enabled) { bg = Theme.S2; fg = Theme.Text3; }
            else if (Primary) { bg = down ? Theme.Accent : hover ? Theme.AccentHi : Theme.Accent; fg = Theme.AccentInk; }
            else { bg = down ? Theme.S3 : hover ? Theme.S4 : Theme.S3; fg = Theme.Text; }
            var r = new RectangleF(0, 0, Width, Height);
            float rad = Height * 0.28f;
            Theme.Fill(g, bg, r, rad);
            if (Focused && ShowFocusCues) Theme.Stroke(g, Primary ? Theme.AccentInk : Theme.Accent, new RectangleF(1, 1, Width - 2, Height - 2), rad, 2);
            g.SmoothingMode = SmoothingMode.None;
            TextRenderer.DrawText(g, Text, Font, ClientRectangle, fg, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.SingleLine);
        }
    }

    class FlatCheck : Control
    {
        bool hover, isChecked;
        public event EventHandler CheckedChanged;
        public bool Checked { get => isChecked; set { if (isChecked == value) return; isChecked = value; Invalidate(); } }

        public FlatCheck()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw | ControlStyles.Selectable, true);
            Cursor = Cursors.Hand;
            TabStop = true;
        }

        void Toggle() { Checked = !Checked; CheckedChanged?.Invoke(this, EventArgs.Empty); }
        protected override void OnClick(EventArgs e) { Focus(); Toggle(); base.OnClick(e); }
        protected override void OnKeyUp(KeyEventArgs e) { if (e.KeyCode == Keys.Space) Toggle(); base.OnKeyUp(e); }
        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
        protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }
        protected override void OnTextChanged(EventArgs e) { base.OnTextChanged(e); Invalidate(); }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.Clear(Parent?.BackColor ?? Theme.Bg);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            float box = Math.Min(Height - 4, Font.Height + 2);
            var r = new RectangleF(1, (Height - box) / 2, box, box);
            if (Checked)
            {
                Theme.Fill(g, hover ? Theme.AccentHi : Theme.Accent, r, box * 0.28f);
                using (var pen = new Pen(Theme.AccentInk, Math.Max(2f, box / 8)) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
                    g.DrawLines(pen, new[] { new PointF(r.X + box * .24f, r.Y + box * .52f), new PointF(r.X + box * .43f, r.Y + box * .7f), new PointF(r.X + box * .77f, r.Y + box * .32f) });
            }
            else
            {
                Theme.Fill(g, Theme.S3, r, box * 0.28f);
                Theme.Stroke(g, hover ? Theme.Text3 : Theme.S4, r, box * 0.28f, 1.5f);
            }
            if (Focused && ShowFocusCues) Theme.Stroke(g, Theme.Accent, new RectangleF(r.X - 1, r.Y - 1, r.Width + 2, r.Height + 2), box * 0.32f, 1.5f);
            g.SmoothingMode = SmoothingMode.None;
            var tr = new Rectangle((int)(box + box * 0.6f), 0, Width - (int)(box * 1.6f), Height);
            TextRenderer.DrawText(g, Text, Font, tr, Enabled ? Theme.Text : Theme.Text3, TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.SingleLine);
        }
    }
}
