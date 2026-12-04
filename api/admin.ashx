<%@ WebHandler Language="C#" Class="KaziAdmin" %>
<%@ Assembly Name="System.Web.Extensions, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35" %>
// Kazi site editor API. Stores everything in ~/App_Data (never served by IIS).
// Security: PBKDF2-SHA256 password hashes, server-side sessions in HttpOnly/Secure/SameSite=Strict
// cookies, idle + absolute session timeout, session bound to browser, login lockout, CSRF header +
// Origin check, strict input validation, image-only uploads checked by content, audit log.
// There is no SQL database, so SQL injection does not apply; all input is validated JSON.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web;
using System.Web.Script.Serialization;

public class KaziAdmin : IHttpHandler
{
    static readonly object Gate = new object();
    const int IdleMinutes = 30, MaxHours = 8, MaxFails = 5, LockMinutes = 15, Iter = 210000;
    const int MaxContent = 1000000, MaxUpload = 5 * 1024 * 1024;
    static readonly string Cookie = "kz_s";

    public bool IsReusable { get { return false; } }

    HttpContext C; string DataDir; JavaScriptSerializer J;

    public void ProcessRequest(HttpContext ctx)
    {
        C = ctx;
        J = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
        var R = ctx.Response;
        R.TrySkipIisCustomErrors = true;
        R.Cache.SetCacheability(HttpCacheability.NoCache);
        R.Cache.SetNoStore();
        R.AppendHeader("X-Content-Type-Options", "nosniff");
        R.ContentType = "application/json; charset=utf-8";
        try
        {
            DataDir = ctx.Server.MapPath("~/App_Data");
            Directory.CreateDirectory(DataDir);
            string a = (ctx.Request.QueryString["a"] ?? "").ToLowerInvariant();
            string m = ctx.Request.HttpMethod;
            if (a == "ping") { Send(200, new { ok = true }); return; }
            if (a == "live" && m == "GET") { R.ContentType = "application/json; charset=utf-8"; R.Write(ReadText("live.json") ?? "{}"); return; }
            if (a == "me" && m == "GET") { var s = Session(); if (s == null) { Send(401, new { error = "login" }); return; } Send(200, new { user = s["user"], role = s["role"] }); return; }

            if (m != "POST") { Send(405, new { error = "method" }); return; }
            if (!CsrfOk()) { Send(403, new { error = "forbidden" }); return; }

            if (a == "login") { Login(); return; }
            if (a == "logout") { Logout(); return; }

            var sess = Session();
            if (sess == null) { Send(401, new { error = "login" }); return; }
            string user = (string)sess["user"], role = (string)sess["role"];

            if (a == "draft") { R.Write(ReadText("draft.json") ?? ReadText("live.json") ?? "{}"); return; }
            if (a == "save" || a == "publish")
            {
                var body = Body(); object content;
                if (body == null || !body.TryGetValue("content", out content)) { Send(400, new { error = "content" }); return; }
                string clean = CleanContent(content);
                if (clean == null) { Send(400, new { error = "invalid content" }); return; }
                lock (Gate)
                {
                    WriteText("draft.json", clean);
                    if (a == "publish") { Backup(); WriteText("live.json", clean); }
                }
                Audit(user, a);
                Send(200, new { ok = true });
                return;
            }
            if (a == "upload") { Upload(user); return; }
            if (a == "chpw")
            {
                var b = Body(); if (b == null) { Send(400, new { error = "input" }); return; }
                string oldp = Str(b, "old", 200), newp = Str(b, "new", 200);
                lock (Gate)
                {
                    var users = Users(); var u = FindUser(users, user);
                    if (u == null || !Verify(u, oldp)) { Audit(user, "chpw-fail"); Send(400, new { error = "Current password is wrong." }); return; }
                    string why = PolicyError(newp, user); if (why != null) { Send(400, new { error = why }); return; }
                    SetPassword(u, newp); SaveUsers(users);
                    KillSessions(user, CurrentTokenHash());
                }
                Audit(user, "chpw"); Send(200, new { ok = true }); return;
            }
            if (a == "resetpw")
            {
                if (role != "superadmin") { Audit(user, "resetpw-denied"); Send(403, new { error = "Only the super admin can reset passwords." }); return; }
                var b = Body(); if (b == null) { Send(400, new { error = "input" }); return; }
                string target = Str(b, "user", 120).ToLowerInvariant(), newp = Str(b, "new", 200);
                lock (Gate)
                {
                    var users = Users(); var u = FindUser(users, target);
                    if (u == null || (string)u["role"] == "superadmin") { Send(400, new { error = "Unknown admin user." }); return; }
                    string why = PolicyError(newp, target); if (why != null) { Send(400, new { error = why }); return; }
                    SetPassword(u, newp); SaveUsers(users); KillSessions(target, null);
                    ClearLock(target);
                }
                Audit(user, "resetpw:" + target); Send(200, new { ok = true }); return;
            }
            if (a == "users")
            {
                if (role != "superadmin") { Send(403, new { error = "forbidden" }); return; }
                var list = Users().Where(u => (string)u["role"] != "superadmin").Select(u => (string)u["u"]).ToArray();
                Send(200, new { users = list }); return;
            }
            Send(404, new { error = "unknown" });
        }
        catch (Exception ex)
        {
            try { File.AppendAllText(Path.Combine(DataDir ?? ctx.Server.MapPath("~/App_Data"), "errors.log"), DateTime.UtcNow.ToString("o") + " " + ex + "\r\n"); } catch { }
            Send(500, new { error = "server" });
        }
    }

    /* ---------- request helpers ---------- */
    void Send(int code, object o) { C.Response.StatusCode = code; C.Response.Write(J.Serialize(o)); }
    string Ip() { return C.Request.UserHostAddress ?? "?"; }
    bool CsrfOk()
    {
        if (C.Request.Headers["X-Kazi"] != "1") return false;
        string origin = C.Request.Headers["Origin"];
        if (!string.IsNullOrEmpty(origin))
        {
            Uri o; if (!Uri.TryCreate(origin, UriKind.Absolute, out o)) return false;
            if (!string.Equals(o.Host, C.Request.Url.Host, StringComparison.OrdinalIgnoreCase)) return false;
        }
        return true;
    }
    Dictionary<string, object> Body()
    {
        if (C.Request.ContentLength > MaxContent + 20000) return null;
        if (!(C.Request.ContentType ?? "").StartsWith("application/json")) return null;
        string txt; using (var r = new StreamReader(C.Request.InputStream, Encoding.UTF8)) txt = r.ReadToEnd();
        try { return J.DeserializeObject(txt) as Dictionary<string, object>; } catch { return null; }
    }
    static string Str(Dictionary<string, object> b, string k, int max)
    {
        object v; if (!b.TryGetValue(k, out v) || !(v is string)) return "";
        var s = (string)v; return s.Length > max ? s.Substring(0, max) : s;
    }

    /* ---------- files ---------- */
    string P(string name) { return Path.Combine(DataDir, name); }
    string ReadText(string name) { lock (Gate) { var p = P(name); return File.Exists(p) ? File.ReadAllText(p, Encoding.UTF8) : null; } }
    void WriteText(string name, string text)
    {
        var p = P(name); var tmp = p + "." + Guid.NewGuid().ToString("N") + ".tmp";
        File.WriteAllText(tmp, text, new UTF8Encoding(false));
        if (File.Exists(p)) File.Replace(tmp, p, null); else File.Move(tmp, p);
    }
    void Backup()
    {
        var live = P("live.json"); if (!File.Exists(live)) return;
        var dir = P("backups"); Directory.CreateDirectory(dir);
        File.Copy(live, Path.Combine(dir, "live-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss") + ".json"), true);
        foreach (var old in new DirectoryInfo(dir).GetFiles("live-*.json").OrderByDescending(f => f.Name).Skip(30)) old.Delete();
    }
    void Audit(string user, string action)
    {
        try { lock (Gate) File.AppendAllText(P("audit.log"), DateTime.UtcNow.ToString("o") + "\t" + Ip() + "\t" + user + "\t" + action + "\r\n"); } catch { }
    }
    Dictionary<string, object> ReadJson(string name)
    {
        var t = ReadText(name); if (t == null) return new Dictionary<string, object>();
        try { return (J.DeserializeObject(t) as Dictionary<string, object>) ?? new Dictionary<string, object>(); } catch { return new Dictionary<string, object>(); }
    }

    /* ---------- content validation ---------- */
    static readonly HashSet<string> TopKeys = new HashSet<string> { "blocks", "hero", "pages", "updatedAt", "publishedAt" };
    string CleanContent(object content)
    {
        var d = content as Dictionary<string, object>; if (d == null) return null;
        var o = new Dictionary<string, object>();
        foreach (var kv in d) if (TopKeys.Contains(kv.Key)) o[kv.Key] = kv.Value;
        if (o.ContainsKey("blocks") && !(o["blocks"] is Dictionary<string, object>)) return null;
        if (o.ContainsKey("hero") && o["hero"] != null && !(o["hero"] is Dictionary<string, object>)) return null;
        if (o.ContainsKey("pages") && !(o["pages"] is object[] || o["pages"] is System.Collections.ArrayList)) return null;
        if (o.ContainsKey("pages"))
        {
            var pages = ((System.Collections.IEnumerable)o["pages"]).Cast<object>().ToList();
            if (pages.Count > 50) return null;
            foreach (var pg in pages)
            {
                var pd = pg as Dictionary<string, object>; if (pd == null) return null;
                object slug; if (!pd.TryGetValue("slug", out slug) || !(slug is string) || !Regex.IsMatch((string)slug, "^[a-z0-9-]{1,40}$")) return null;
            }
        }
        if (Depth(o, 0) > 12) return null;
        string s = J.Serialize(o);
        return s.Length > MaxContent ? null : s;
    }
    static int Depth(object v, int d)
    {
        var dict = v as Dictionary<string, object>;
        if (dict != null) return dict.Values.Select(x => Depth(x, d + 1)).DefaultIfEmpty(d + 1).Max();
        var en = v as System.Collections.IEnumerable;
        if (en != null && !(v is string)) return en.Cast<object>().Select(x => Depth(x, d + 1)).DefaultIfEmpty(d + 1).Max();
        return d;
    }

    /* ---------- users & passwords ---------- */
    List<Dictionary<string, object>> Users()
    {
        var root = ReadJson("users.json"); object list;
        if (!root.TryGetValue("users", out list)) return new List<Dictionary<string, object>>();
        return ((System.Collections.IEnumerable)list).Cast<object>().OfType<Dictionary<string, object>>().ToList();
    }
    void SaveUsers(List<Dictionary<string, object>> users) { WriteText("users.json", J.Serialize(new Dictionary<string, object> { { "users", users } })); }
    static Dictionary<string, object> FindUser(List<Dictionary<string, object>> users, string name)
    {
        return users.FirstOrDefault(u => string.Equals((string)u["u"], name, StringComparison.OrdinalIgnoreCase));
    }
    static byte[] Pbkdf2(string password, byte[] salt, int iter, int len)
    {
        using (var h = new HMACSHA256(Encoding.UTF8.GetBytes(password)))
        {
            var outb = new byte[len]; int pos = 0, blocks = (len + 31) / 32;
            for (int i = 1; i <= blocks; i++)
            {
                var s = new byte[salt.Length + 4]; Buffer.BlockCopy(salt, 0, s, 0, salt.Length);
                s[salt.Length] = (byte)(i >> 24); s[salt.Length + 1] = (byte)(i >> 16); s[salt.Length + 2] = (byte)(i >> 8); s[salt.Length + 3] = (byte)i;
                var u = h.ComputeHash(s); var t = (byte[])u.Clone();
                for (int c = 1; c < iter; c++) { u = h.ComputeHash(u); for (int k = 0; k < t.Length; k++) t[k] ^= u[k]; }
                int n = Math.Min(t.Length, len - pos); Buffer.BlockCopy(t, 0, outb, pos, n); pos += n;
            }
            return outb;
        }
    }
    static bool SlowEquals(byte[] a, byte[] b)
    {
        if (a == null || b == null) return false;
        int diff = a.Length ^ b.Length; for (int i = 0; i < a.Length && i < b.Length; i++) diff |= a[i] ^ b[i];
        return diff == 0;
    }
    static bool Verify(Dictionary<string, object> u, string pw)
    {
        try
        {
            var salt = Convert.FromBase64String((string)u["salt"]); var hash = Convert.FromBase64String((string)u["hash"]);
            int iter = Convert.ToInt32(u["iter"]);
            return SlowEquals(Pbkdf2(pw ?? "", salt, iter, hash.Length), hash);
        }
        catch { return false; }
    }
    static void SetPassword(Dictionary<string, object> u, string pw)
    {
        var salt = new byte[16]; using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(salt);
        u["salt"] = Convert.ToBase64String(salt); u["iter"] = Iter; u["hash"] = Convert.ToBase64String(Pbkdf2(pw, salt, Iter, 32));
        u["changed"] = DateTime.UtcNow.ToString("o");
    }
    static string PolicyError(string pw, string user)
    {
        if (pw == null || pw.Length < 8) return "Use at least 8 characters.";
        if (!Regex.IsMatch(pw, "[A-Za-z]") || !Regex.IsMatch(pw, "[0-9]")) return "Use letters and numbers.";
        if (string.Equals(pw, user, StringComparison.OrdinalIgnoreCase)) return "The password cannot be the user name.";
        return null;
    }

    /* ---------- login lockout ---------- */
    string LockKey(string user) { return user.ToLowerInvariant() + "|" + Ip(); }
    bool Locked(string user)
    {
        var l = ReadJson("lockout.json"); object v; if (!l.TryGetValue(LockKey(user), out v)) return false;
        var d = v as Dictionary<string, object>; if (d == null || !d.ContainsKey("until")) return false;
        return DateTime.Parse((string)d["until"]).ToUniversalTime() > DateTime.UtcNow;
    }
    void Fail(string user)
    {
        lock (Gate)
        {
            var l = ReadJson("lockout.json"); var key = LockKey(user); object v; int fails = 0;
            if (l.TryGetValue(key, out v)) { var d = v as Dictionary<string, object>; if (d != null && d.ContainsKey("fails")) fails = Convert.ToInt32(d["fails"]); }
            fails++;
            var e = new Dictionary<string, object> { { "fails", fails }, { "last", DateTime.UtcNow.ToString("o") } };
            if (fails >= MaxFails) { e["until"] = DateTime.UtcNow.AddMinutes(LockMinutes).ToString("o"); e["fails"] = 0; }
            l[key] = e;
            foreach (var k in l.Keys.ToList()) { var d = l[k] as Dictionary<string, object>; if (d != null && d.ContainsKey("last") && DateTime.Parse((string)d["last"]).ToUniversalTime() < DateTime.UtcNow.AddDays(-1)) l.Remove(k); }
            WriteText("lockout.json", J.Serialize(l));
        }
    }
    void ClearLock(string user)
    {
        var l = ReadJson("lockout.json"); var prefix = user.ToLowerInvariant() + "|";
        foreach (var k in l.Keys.Where(k => k.StartsWith(prefix)).ToList()) l.Remove(k);
        WriteText("lockout.json", J.Serialize(l));
    }

    /* ---------- sessions ---------- */
    static string Sha(string s) { using (var h = SHA256.Create()) return Convert.ToBase64String(h.ComputeHash(Encoding.UTF8.GetBytes(s))); }
    string UaHash() { return Sha(C.Request.UserAgent ?? ""); }
    string CurrentTokenHash() { var c = C.Request.Cookies[Cookie]; return c == null || string.IsNullOrEmpty(c.Value) ? null : Sha(c.Value); }
    bool Secure() { return C.Request.IsSecureConnection || string.Equals(C.Request.Headers["X-Forwarded-Proto"], "https", StringComparison.OrdinalIgnoreCase); }
    void SetCookie(string value, bool expire)
    {
        var sb = new StringBuilder(Cookie + "=" + value + "; Path=/; HttpOnly; SameSite=Strict");
        if (Secure()) sb.Append("; Secure");
        if (expire) sb.Append("; Max-Age=0");
        C.Response.AppendHeader("Set-Cookie", sb.ToString());
    }
    Dictionary<string, object> Session()
    {
        var th = CurrentTokenHash(); if (th == null) return null;
        lock (Gate)
        {
            var all = ReadJson("sessions.json"); object v;
            if (!all.TryGetValue(th, out v)) return null;
            var s = v as Dictionary<string, object>; if (s == null) return null;
            var now = DateTime.UtcNow;
            var created = DateTime.Parse((string)s["created"]).ToUniversalTime(); var last = DateTime.Parse((string)s["last"]).ToUniversalTime();
            if (now - last > TimeSpan.FromMinutes(IdleMinutes) || now - created > TimeSpan.FromHours(MaxHours) || (string)s["ua"] != UaHash())
            { all.Remove(th); WriteText("sessions.json", J.Serialize(all)); return null; }
            var users = Users(); var u = FindUser(users, (string)s["user"]);
            if (u == null) { all.Remove(th); WriteText("sessions.json", J.Serialize(all)); return null; }
            s["role"] = (string)u["role"];
            if (now - last > TimeSpan.FromMinutes(1)) { s["last"] = now.ToString("o"); WriteText("sessions.json", J.Serialize(all)); }
            return s;
        }
    }
    void KillSessions(string user, string keepHash)
    {
        var all = ReadJson("sessions.json");
        foreach (var k in all.Keys.ToList()) { var s = all[k] as Dictionary<string, object>; if (s != null && string.Equals((string)s["user"], user, StringComparison.OrdinalIgnoreCase) && k != keepHash) all.Remove(k); }
        WriteText("sessions.json", J.Serialize(all));
    }
    void Login()
    {
        var b = Body(); if (b == null) { Send(400, new { error = "input" }); return; }
        string user = Str(b, "user", 120).Trim(), pw = Str(b, "pass", 200);
        if (user.Length == 0 || pw.Length == 0) { Send(400, new { error = "Enter user name and password." }); return; }
        if (Locked(user)) { Audit(user, "login-locked"); Send(429, new { error = "Too many failed tries. Wait 15 minutes and try again." }); return; }
        var users = Users(); var u = FindUser(users, user);
        bool ok = u != null ? Verify(u, pw) : Verify(new Dictionary<string, object> { { "salt", "AAAAAAAAAAAAAAAAAAAAAA==" }, { "hash", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" }, { "iter", Iter } }, pw) && false;
        if (!ok) { Fail(user); Audit(user, "login-fail"); Send(401, new { error = "Wrong user name or password." }); return; }
        var tok = new byte[32]; using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(tok);
        string token = Convert.ToBase64String(tok).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        lock (Gate)
        {
            var all = ReadJson("sessions.json"); var now = DateTime.UtcNow;
            foreach (var k in all.Keys.ToList()) { var s = all[k] as Dictionary<string, object>; if (s == null || DateTime.Parse((string)s["last"]).ToUniversalTime() < now.AddMinutes(-IdleMinutes) || DateTime.Parse((string)s["created"]).ToUniversalTime() < now.AddHours(-MaxHours)) all.Remove(k); }
            var old = CurrentTokenHash(); if (old != null) all.Remove(old);
            all[Sha(token)] = new Dictionary<string, object> { { "user", (string)u["u"] }, { "role", (string)u["role"] }, { "created", now.ToString("o") }, { "last", now.ToString("o") }, { "ua", UaHash() }, { "ip", Ip() } };
            WriteText("sessions.json", J.Serialize(all));
            ClearLock(user);
        }
        SetCookie(token, false);
        Audit((string)u["u"], "login");
        Send(200, new { user = (string)u["u"], role = (string)u["role"] });
    }
    void Logout()
    {
        var th = CurrentTokenHash();
        if (th != null) lock (Gate) { var all = ReadJson("sessions.json"); if (all.Remove(th)) WriteText("sessions.json", J.Serialize(all)); }
        SetCookie("", true);
        Send(200, new { ok = true });
    }

    /* ---------- uploads (images only, checked by content) ---------- */
    void Upload(string user)
    {
        if (C.Request.Files.Count != 1) { Send(400, new { error = "Choose one picture." }); return; }
        var f = C.Request.Files[0];
        if (f.ContentLength <= 0 || f.ContentLength > MaxUpload) { Send(400, new { error = "Pictures must be under 5 MB." }); return; }
        var head = new byte[12]; f.InputStream.Read(head, 0, 12); f.InputStream.Position = 0;
        string ext = null;
        if (head[0] == 0xFF && head[1] == 0xD8 && head[2] == 0xFF) ext = ".jpg";
        else if (head[0] == 0x89 && head[1] == 0x50 && head[2] == 0x4E && head[3] == 0x47) ext = ".png";
        else if (head[0] == 0x47 && head[1] == 0x49 && head[2] == 0x46 && head[3] == 0x38) ext = ".gif";
        else if (head[0] == 0x52 && head[1] == 0x49 && head[2] == 0x46 && head[3] == 0x46 && head[8] == 0x57 && head[9] == 0x45 && head[10] == 0x42 && head[11] == 0x50) ext = ".webp";
        if (ext == null) { Send(400, new { error = "Only JPG, PNG, GIF or WebP pictures." }); return; }
        var dir = C.Server.MapPath("~/uploads"); Directory.CreateDirectory(dir);
        var rnd = new byte[10]; using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(rnd);
        string name = DateTime.UtcNow.ToString("yyyyMM") + "-" + BitConverter.ToString(rnd).Replace("-", "").ToLowerInvariant() + ext;
        f.SaveAs(Path.Combine(dir, name));
        Audit(user, "upload:" + name);
        Send(200, new { url = "uploads/" + name });
    }
}
