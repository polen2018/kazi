/* Kazi site editor: visual page editor (Elementor-style) for owners and editors.
   - Visitors: the published content ("site/live") is applied over the static page.
   - Editors: an admin bar, per-card Edit / View / Save, hero settings, new pages, Publish.
   Content is stored in the artifact's db capability. Stored text is never treated as
   markup except a small whitelist of inline tags that is rebuilt on every apply. */
(function () {
  "use strict";
  var BUILTIN = ["home", "about", "divisions", "plant", "leadership", "gallery", "insights", "contact"];
  var RESERVED = BUILTIN.concat(["admin", "main", "settings", "sidebar", "customize", "upgrade", "downloads"]);
  var BLOCK_SEL = ".card,.shead,.banner .wrap,.stats .wrap > div,.qitem,.stack,.mdtext,.prose,.dl,.portrait,.pcard,footer .wrap > *";
  var SKIP_SEL = "[data-ek-ui],script,style,svg,canvas,form,input,textarea,select,.rmbtn,.caret,.pills,.pgrid,.masonry,.ring,.team4,.rfilter,.rnav,#pillars,[data-person]";
  var INLINE = { B: 1, STRONG: 1, I: 1, EM: 1, U: 1, BR: 1, A: 1, SPAN: 1, SMALL: 1, SUP: 1, SUB: 1, MARK: 1 };

  /* ---------- 1. tag the static blocks now, before other scripts change the page ---------- */
  var BLOCKS = {}, ORDER = [];
  function sigOf(el) {
    var t = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120), h = 0;
    for (var i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }
  function hasText(el) { return /\S/.test(el.textContent || ""); }
  (function tag() {
    var scopes = [].slice.call(document.querySelectorAll(".page")).map(function (p) { return { el: p, id: p.id.replace("page-", "") }; });
    var f = document.querySelector("footer"); if (f) scopes.push({ el: f, id: "footer" });
    scopes.forEach(function (sc) {
      var found = [].slice.call(sc.el.querySelectorAll(BLOCK_SEL)).filter(function (b) {
        return hasText(b) && !b.closest(SKIP_SEL) && !b.closest(".hero");
      });
      found = found.filter(function (b) { return !found.some(function (o) { return o !== b && o.contains(b); }); });
      found.forEach(function (b, n) {
        var key = sc.id + "-" + n;
        b.setAttribute("data-ek", key);
        BLOCKS[key] = { el: b, sig: sigOf(b), page: sc.id };
        ORDER.push(key);
      });
    });
  })();

  /* ---------- helpers ---------- */
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return [].slice.call((r || document).querySelectorAll(s)); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function clone(o) { return JSON.parse(JSON.stringify(o || {})); }
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === "text") e.textContent = attrs[k];
      else if (k === "on") Object.keys(attrs.on).forEach(function (ev) { e.addEventListener(ev, attrs.on[ev]); });
      else if (attrs[k] != null && attrs[k] !== false) e.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (k) { if (k != null) e.appendChild(typeof k === "string" ? document.createTextNode(k) : k); });
    return e;
  }
  function safeSrc(u) {
    u = String(u || "").trim();
    if (/^https:\/\//i.test(u) || /^\/_blob\//.test(u) || /^assets\/[\w\-./]+$/.test(u) || /^uploads\/[\w\-.]+$/.test(u)) return u;
    return "";
  }
  function safeHref(u) {
    u = String(u || "").trim();
    if (/^https:\/\//i.test(u) || /^#[\w-]*$/.test(u) || /^mailto:[^\s"<>]+$/i.test(u) || /^tel:[+\d\s()-]+$/i.test(u)) return u;
    return "";
  }
  /* rebuild limited inline HTML: only whitelisted tags, only href/class attributes */
  function cleanHTML(html) {
    var t = document.createElement("template"); t.innerHTML = String(html || "");
    return ser(t.content);
  }
  function ser(node) {
    var out = "";
    node.childNodes.forEach(function (c) {
      if (c.nodeType === 3) { out += esc(c.nodeValue); return; }
      if (c.nodeType !== 1) return;
      var tg = c.tagName;
      if (tg === "BR") { out += "<br>"; return; }
      if (!INLINE[tg]) { out += ser(c); return; }
      var t = tg.toLowerCase(), a = "";
      var cls = c.getAttribute("class");
      if (cls && /^[\w -]+$/.test(cls)) a += ' class="' + esc(cls) + '"';
      if (tg === "A") { var h = safeHref(c.getAttribute("href")); if (h) a += ' href="' + esc(h) + '"'; if (/^https:/i.test(h)) a += ' target="_blank" rel="noopener noreferrer"'; }
      out += "<" + t + a + ">" + ser(c) + "</" + t + ">";
    });
    return out;
  }
  /* "**bold**" in plain fields becomes <strong>, built with DOM nodes */
  function mdNodes(target, text) {
    target.textContent = "";
    String(text || "").split(/(\*\*[^*]+\*\*)/).forEach(function (part) {
      if (!part) return;
      if (/^\*\*[^*]+\*\*$/.test(part)) target.appendChild(el("strong", { text: part.slice(2, -2) }));
      else target.appendChild(document.createTextNode(part));
    });
  }
  function nodesToMd(e) {
    var s = "";
    e.childNodes.forEach(function (c) {
      if (c.nodeType === 3) s += c.nodeValue;
      else if (c.nodeType === 1) s += (c.tagName === "STRONG" || c.tagName === "B") ? "**" + c.textContent + "**" : c.textContent;
    });
    return s.replace(/\s+/g, " ").trim();
  }
  function ago(ts) {
    if (!ts) return "";
    var s = Math.round((Date.now() - ts) / 1000);
    if (s < 60) return "just now"; if (s < 3600) return Math.round(s / 60) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago"; return new Date(ts).toLocaleDateString();
  }

  /* ---------- 2. units: the editable text pieces of a block ---------- */
  function skipEl(c) { return c.matches(SKIP_SEL) || c.hasAttribute("hidden"); }
  function directText(c) { for (var n = c.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && /\S/.test(n.nodeValue)) return true; return false; }
  function allInline(c) { return $$("*", c).every(function (d) { return INLINE[d.tagName]; }); }
  function wrapLoose(c) {
    [].slice.call(c.childNodes).forEach(function (n) {
      if (n.nodeType === 3 && /\S/.test(n.nodeValue)) { var s = el("span", { "data-eku": "" }); c.insertBefore(s, n); s.appendChild(n); }
    });
  }
  function getUnits(b) {
    var out = [];
    (function walk(p) {
      if (directText(p) && p !== b) {
        if (allInline(p)) { out.push(p); return; }
        wrapLoose(p);
      } else if (p === b && directText(b)) wrapLoose(b);
      for (var c = p.firstElementChild; c; c = c.nextElementSibling) {
        if (skipEl(c)) continue;
        walk(c);
      }
    })(b);
    return out;
  }
  function getImgs(b) { return $$("img", b).filter(function (i) { return !i.closest(SKIP_SEL); }); }
  function readState(key) {
    var B = BLOCKS[key], u = getUnits(B.el);
    return {
      sig: B.sig,
      t: u.map(function (x) { return x.hasAttribute("data-count") ? String(x.dataset.count) + (x.dataset.suffix || "") : cleanHTML(x.innerHTML); }),
      i: getImgs(B.el).map(function (im) { return { s: im.getAttribute("src") || "", a: im.getAttribute("alt") || "" }; })
    };
  }
  function writeState(key, st) {
    var B = BLOCKS[key]; if (!B || !st || st.sig !== B.sig) return false;
    var u = getUnits(B.el);
    if (st.t && st.t.length === u.length) u.forEach(function (x, n) {
      if (x.hasAttribute("data-count")) {
        if (String(x.dataset.count) + (x.dataset.suffix || "") === String(st.t[n])) return;
        var nx = x.cloneNode(false); nx.removeAttribute("data-count"); nx.removeAttribute("data-suffix"); nx.removeAttribute("data-plain");
        nx.textContent = String(st.t[n]).replace(/<[^>]*>/g, ""); x.replaceWith(nx);
      } else { var v = cleanHTML(st.t[n]); if (cleanHTML(x.innerHTML) !== v) x.innerHTML = v; }
    });
    var im = getImgs(B.el);
    if (st.i && st.i.length === im.length) im.forEach(function (x, n) {
      var s = safeSrc(st.i[n].s); if (s && x.getAttribute("src") !== s) { x.removeAttribute("srcset"); x.setAttribute("src", s); }
      x.setAttribute("alt", String(st.i[n].a || ""));
    });
    return true;
  }

  /* ---------- 3. hero ---------- */
  var HERO_DEFAULT = null;
  function heroEls() {
    return {
      badge: $(".hcopy > .badge"), h1: $("#hero-h1"), lead: $(".hcopy .lead"),
      cta: $$(".hcopy .cta a"), rail: $$("#stages button[data-s]"), shots: $$(".hshot img")
    };
  }
  function readHero() {
    var H = heroEls(); if (!H.h1) return null;
    var em = $("em", H.h1), a = "";
    H.h1.childNodes.forEach(function (n) { if (n.nodeType === 3) a += n.nodeValue; });
    var ST = window.__heroStages || [];
    return {
      badge: H.badge ? H.badge.textContent.trim() : "",
      h1a: a.replace(/\s+/g, " ").trim(), h1b: em ? em.textContent.trim() : "",
      lead: H.lead ? nodesToMd(H.lead) : "",
      cta1: H.cta[0] ? H.cta[0].textContent.trim() : "", cta2: H.cta[1] ? H.cta[1].textContent.trim() : "",
      stages: H.rail.map(function (r, i) {
        var b = $("b", r), sm = b && $("small", b), title = "";
        if (b) b.childNodes.forEach(function (n) { if (n !== sm) title += n.textContent; });
        return { word: ST[i] ? ST[i].word : title.trim(), title: title.trim(), text: ($("span", r) || {}).textContent || "", img: H.shots[i] ? H.shots[i].getAttribute("src") : "" };
      })
    };
  }
  function applyHero(h) {
    var H = heroEls(); if (!h || !H.h1) return;
    if (H.badge) H.badge.textContent = h.badge || "";
    H.h1.textContent = ""; H.h1.appendChild(document.createTextNode((h.h1a || "") + " "));
    if (h.h1b) H.h1.appendChild(el("em", { text: h.h1b }));
    if (H.lead) mdNodes(H.lead, h.lead);
    if (H.cta[0]) H.cta[0].textContent = h.cta1 || ""; if (H.cta[1]) H.cta[1].textContent = h.cta2 || "";
    var ST = window.__heroStages || [];
    (h.stages || []).forEach(function (s, i) {
      var r = H.rail[i]; if (!r) return;
      var b = $("b", r), sm = b && $("small", b);
      if (b) { b.textContent = ""; if (sm) b.appendChild(sm); b.appendChild(document.createTextNode(s.title || "")); }
      var sp = $("span", r); if (sp) sp.textContent = s.text || "";
      var src = safeSrc(s.img); if (src && H.shots[i]) H.shots[i].setAttribute("src", src);
      if (ST[i] && s.word) { ST[i].word = s.word; ST[i].name = s.word.toUpperCase(); }
    });
    if (window.__heroRefresh) try { window.__heroRefresh(); } catch (e) { }
  }

  /* ---------- 4. custom pages ---------- */
  var rendered = [];
  function slugify(t) { return String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40); }
  function renderBlock(bl, idx) {
    var wrap = el("div", { class: "cpb cpb-" + bl.type, "data-cpb": idx });
    if (bl.type === "heading") wrap.appendChild(el("h2", { text: bl.text || "" }));
    else if (bl.type === "text") (bl.text || "").split(/\n\s*\n/).forEach(function (para) { var p = el("p"); mdNodes(p, para.trim()); wrap.appendChild(p); });
    else if (bl.type === "image") {
      var s = safeSrc(bl.src);
      var fig = el("figure", null, [s ? el("img", { src: s, alt: bl.alt || "", loading: "lazy" }) : el("div", { class: "cpb-empty", text: "No image chosen" })]);
      if (bl.caption) fig.appendChild(el("figcaption", { text: bl.caption }));
      wrap.appendChild(fig);
    } else if (bl.type === "button") {
      var h = safeHref(bl.href) || "#contact";
      wrap.appendChild(el("a", { class: "btn" + (bl.style === "out" ? " out" : ""), href: h, target: /^https:/i.test(h) ? "_blank" : null, rel: /^https:/i.test(h) ? "noopener noreferrer" : null, text: bl.label || "Learn more" }));
    } else if (bl.type === "cards") {
      var g = el("div", { class: "cards3" });
      (bl.items || []).forEach(function (it) {
        var c = el("div", { class: "card lift" });
        var s2 = safeSrc(it.img); if (s2) c.appendChild(el("img", { class: "cpb-cimg", src: s2, alt: "", loading: "lazy" }));
        if (it.badge) c.appendChild(el("span", { class: "badge tan", text: it.badge }));
        c.appendChild(el("h3", { text: it.title || "" }));
        var p = el("p"); mdNodes(p, it.text || ""); c.appendChild(p);
        g.appendChild(c);
      });
      wrap.appendChild(g);
    }
    return wrap;
  }
  function renderPages(pages) {
    var visible = rendered.filter(function (s) { var pg = document.getElementById("page-" + s); return pg && !pg.hidden; })[0];
    rendered.forEach(function (slug) {
      var pg = document.getElementById("page-" + slug); if (pg) pg.remove();
      var a = $('#nav a[data-v="' + slug + '"]'); if (a) a.remove();
      if (window.__removeView) window.__removeView(slug);
    });
    rendered = [];
    var foot = $("footer"), nav = $("#nav"), contact = $('#nav > a[data-v="contact"]');
    (pages || []).forEach(function (p) {
      var slug = slugify(p.slug); if (!slug || RESERVED.indexOf(slug) >= 0 || rendered.indexOf(slug) >= 0) return;
      var body = el("div", { class: "wrap cpg" });
      (p.blocks || []).forEach(function (bl, i) { body.appendChild(renderBlock(bl, i)); });
      if (!(p.blocks || []).length) body.appendChild(el("p", { class: "cpb-empty", text: "This page has no content yet." }));
      var page = el("div", { class: "page", id: "page-" + slug, hidden: "", "data-title": (p.title || slug) + " | KAZI ADDITIVE LIMITED", "data-custom": "" }, [
        el("section", { class: "banner" }, [el("div", { class: "wrap" }, [
          el("span", { class: "crumb", text: "Home / " + (p.title || slug) }),
          el("h1", { text: p.title || slug }),
          p.sub ? el("p", { text: p.sub }) : null])]),
        el("section", { class: "section" }, [body])
      ]);
      foot.parentNode.insertBefore(page, foot);
      if (window.__addView) window.__addView(slug);
      if (p.nav !== false && nav) {
        var a = el("a", { href: "#" + slug, "data-v": slug, "data-custom": "", text: p.navLabel || p.title || slug });
        if (contact) nav.insertBefore(a, contact); else nav.appendChild(a);
      }
      rendered.push(slug);
    });
    var h = location.hash.replace("#", "");
    if (visible && rendered.indexOf(visible) >= 0) {
      document.getElementById("page-" + visible).hidden = false;
      var na = $('#nav a[data-v="' + visible + '"]'); if (na) na.setAttribute("aria-current", "page");
    } else if (rendered.indexOf(h) >= 0 && window.__showView) window.__showView(h);
  }

  /* ---------- 5. apply a whole state ---------- */
  var ORIG = {}, heroChanged = false;
  function applyAll(state) {
    state = state || {};
    ORDER.forEach(function (k) {
      if (!ORIG[k]) ORIG[k] = readState(k);
      writeState(k, ORIG[k]);
      if (state.blocks && state.blocks[k]) writeState(k, state.blocks[k]);
    });
    if (!HERO_DEFAULT) HERO_DEFAULT = readHero();
    if (state.hero) { applyHero(state.hero); heroChanged = true; }
    else if (heroChanged) { applyHero(HERO_DEFAULT); heroChanged = false; }
    renderPages(state.pages || []);
  }

  /* ---------- 6. boot ---------- */
  var db = null, user = null, assets = null, canEdit = false, live = {}, draft = null;
  var MODE = null, ME = null; /* MODE: "claude" (demo link) or "api" (own hosting) */
  function ready() { return new Promise(function (r) { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { setTimeout(r, 0); }); else setTimeout(r, 0); }); }
  function withTimeout(p, ms) { return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej({ code: "timeout" }); }, ms); })]); }
  function getDoc(path) { return withTimeout(db.doc(path).get(), 10000).then(function (s) { return s.exists ? clone(s.data()) : null; }); }
  function api(a, body, form) {
    var o = { method: body === undefined ? "GET" : "POST", credentials: "same-origin", headers: { "X-Kazi": "1" } };
    if (body !== undefined) { if (form) o.body = body; else { o.headers["Content-Type"] = "application/json"; o.body = JSON.stringify(body); } }
    return withTimeout(fetch("api/admin.ashx?a=" + a, o), 20000).then(function (r) {
      return r.text().then(function (t) {
        var j = {}; try { j = t ? JSON.parse(t) : {}; } catch (x) { j = { error: "bad response" }; }
        if (!r.ok) { var e = new Error(j.error || ("HTTP " + r.status)); e.status = r.status; e.code = j.error || ("HTTP " + r.status); throw e; }
        return j;
      });
    });
  }
  /* one storage interface for both places */
  var S = {
    live: function () { return MODE === "api" ? api("live") : getDoc("site/live"); },
    draft: function () { return MODE === "api" ? api("draft", {}) : getDoc("site/draft"); },
    save: function (b) { return MODE === "api" ? api("save", { content: b }) : db.doc("site/draft").set(b); },
    publish: function (b) { return MODE === "api" ? api("publish", { content: b }) : db.doc("site/live").set(b); },
    upload: function (f) {
      if (MODE === "api") { var fd = new FormData(); fd.append("file", f); return api("upload", fd, true); }
      if (!assets) return Promise.reject({ code: "uploads are for editors only" });
      return assets.upload(f);
    }
  };
  function isEmpty(o) { return !o || !Object.keys(o).length; }

  ready().then(function () {
    if (window.claude && typeof window.claude.use === "function") {
      MODE = "claude";
      return window.claude.use("db").then(function (d) {
        db = d; if (!db) return;
        return window.claude.use("user").then(function (u) {
          user = u;
          return (user && user.canEdit ? user.canEdit().catch(function () { return false; }) : Promise.resolve(false));
        }).then(function (ce) {
          canEdit = !!ce;
          return S.live().catch(function () { return null; });
        }).then(function (lv) {
          live = lv || {};
          if (!isEmpty(live)) applyAll(live);
          if (canEdit) { addFab(); if (location.hash === "#admin") enterEditor(); }
        });
      });
    }
    if (!/^https?:$/.test(location.protocol)) return;
    MODE = "api";
    return S.live().then(function (lv) { live = lv || {}; if (!isEmpty(live)) applyAll(live); }, function () { live = {}; })
      .then(function () {
        var want = location.hash === "#admin" || hasFlag();
        if (!want) return;
        return api("me").then(function (m) { ME = m; canEdit = true; addFab(); if (location.hash === "#admin") enterEditor(); },
          function () { canEdit = false; ME = null; if (location.hash === "#admin") loginDialog(); });
      });
  }).catch(function (e) { if (window.console) console.warn("site editor:", e); });

  function hasFlag() { try { return sessionStorage.getItem("kz_admin") === "1"; } catch (e) { return false; } }
  function setFlag(on) { try { if (on) sessionStorage.setItem("kz_admin", "1"); else sessionStorage.removeItem("kz_admin"); } catch (e) { } }

  /* ---------- login, account, session lock (own hosting only) ---------- */
  function loginDialog(note) {
    if ($(".ek-login")) return;
    var u = el("input", { type: "text", autocomplete: "username", "aria-label": "User name", maxlength: "120" });
    var p = el("input", { type: "password", autocomplete: "current-password", "aria-label": "Password", maxlength: "200" });
    var msg = el("p", { class: "ek-warn", role: "alert" });
    var busy = false;
    var m = modal("Admin login", [
      note ? el("p", { class: "ek-note", text: note }) : null,
      el("label", { class: "ek-f" }, [el("span", { text: "User name" }), u]),
      el("label", { class: "ek-f" }, [el("span", { text: "Password" }), p]), msg,
      el("p", { class: "ek-note", text: "For your safety the session locks after 30 minutes without activity. After 5 wrong tries, login is blocked for 15 minutes." })
    ].filter(Boolean), [["Cancel", function () { if (location.hash === "#admin") location.hash = "home"; }], ["Log in", function () {
      if (busy) return false;
      if (!u.value.trim() || !p.value) { msg.textContent = "Enter user name and password."; return false; }
      busy = true; msg.textContent = "Checking…";
      api("login", { user: u.value.trim(), pass: p.value }).then(function (r) {
        p.value = ""; ME = r; canEdit = true; setFlag(true); m.remove(); addFab(); toast("Welcome, " + r.user);
        if (!ON) enterEditor();
      }, function (e) { busy = false; p.value = ""; msg.textContent = e.code === "server" ? "The server had a problem. Try again." : (e.message || "Login failed."); p.focus(); });
      return false;
    }, "pri"]]);
    m.classList.add("ek-login");
    u.focus();
  }
  function sessionLost() {
    canEdit = false; ME = null;
    loginDialog("Your session has ended or was locked. Log in again to continue. Unsaved card edits are still on the screen.");
  }
  function accountDialog() {
    if (MODE !== "api" || !ME) return;
    var cur = el("input", { type: "password", autocomplete: "current-password" }), n1 = el("input", { type: "password", autocomplete: "new-password" }), n2 = el("input", { type: "password", autocomplete: "new-password" });
    var msg = el("p", { class: "ek-warn", role: "alert" });
    var body = [el("p", { class: "ek-note", text: "Signed in as " + ME.user + (ME.role === "superadmin" ? " (super admin)" : " (admin)") }),
      el("h4", { text: "Change my password" }),
      el("label", { class: "ek-f" }, [el("span", { text: "Current password" }), cur]),
      el("label", { class: "ek-f" }, [el("span", { text: "New password (8+ characters, letters and numbers)" }), n1]),
      el("label", { class: "ek-f" }, [el("span", { text: "Repeat new password" }), n2]), msg,
      el("button", { type: "button", class: "ek-b ek-pri", on: { click: function () {
        if (n1.value !== n2.value) { msg.textContent = "The new passwords do not match."; return; }
        msg.textContent = "Saving…";
        api("chpw", { old: cur.value, "new": n1.value }).then(function () { cur.value = n1.value = n2.value = ""; msg.textContent = ""; toast("Password changed. Other sessions were signed out."); },
          function (e) { if (e.status === 401) { m.remove(); sessionLost(); return; } msg.textContent = e.message; });
      } } }, ["Change password"])];
    if (ME.role === "superadmin") {
      var who = el("select", { "aria-label": "Admin user" }, [el("option", { value: "admin", text: "admin" })]);
      var r1 = el("input", { type: "password", autocomplete: "new-password" }), r2 = el("input", { type: "password", autocomplete: "new-password" });
      var rmsg = el("p", { class: "ek-warn", role: "alert" });
      api("users", {}).then(function (r) { who.textContent = ""; (r.users || []).forEach(function (x) { who.appendChild(el("option", { value: x, text: x })); }); }, function () { });
      body = body.concat([el("hr"), el("h4", { text: "Reset an admin password (super admin)" }),
        el("label", { class: "ek-f" }, [el("span", { text: "Admin user" }), who]),
        el("label", { class: "ek-f" }, [el("span", { text: "New password" }), r1]),
        el("label", { class: "ek-f" }, [el("span", { text: "Repeat new password" }), r2]), rmsg,
        el("button", { type: "button", class: "ek-b ek-danger", on: { click: function () {
          if (r1.value !== r2.value) { rmsg.textContent = "The passwords do not match."; return; }
          rmsg.textContent = "Saving…";
          api("resetpw", { user: who.value, "new": r1.value }).then(function () { r1.value = r2.value = ""; rmsg.textContent = ""; toast("Password reset. That admin was signed out everywhere."); },
            function (e) { if (e.status === 401) { m.remove(); sessionLost(); return; } rmsg.textContent = e.message; });
        } } }, ["Reset password"])]);
    }
    var m = modal("My account", body, [["Close", null], ["Log out", function () { logout(); }, "danger"]]);
  }
  function logout() {
    api("logout", {}).then(function () { }, function () { }).then(function () {
      setFlag(false); ME = null; canEdit = false;
      if (ON) { dirty = {}; doExit(); }
      var f = $(".ek-fab"); if (f) f.remove(); var fl = $(".ek-flink"); if (fl) fl.remove();
      toast("Logged out.");
    });
  }
  /* idle lock: after 30 minutes without activity, check the session */
  var lastAct = Date.now();
  ["mousemove", "keydown", "click", "touchstart", "scroll"].forEach(function (ev) { window.addEventListener(ev, function () { lastAct = Date.now(); }, { passive: true }); });
  setInterval(function () {
    if (MODE !== "api" || !ON) return;
    if (Date.now() - lastAct > 30 * 60 * 1000) api("me").then(function () { }, function (e) { if (e.status === 401) sessionLost(); });
  }, 60000);
  document.addEventListener("visibilitychange", function () {
    if (MODE === "api" && ON && document.visibilityState === "visible") api("me").then(function (m) { ME = m; }, function (e) { if (e.status === 401) sessionLost(); });
  });

  window.addEventListener("hashchange", function () {
    if (location.hash === "#admin") { if (canEdit) enterEditor(); else if (MODE === "api") loginDialog(); }
    if (ON) syncPageSelect();
  });

  /* ---------- 7. editor UI ---------- */
  var ON = false, bar = null, drawer = null, dirty = {}, saving = 0, wq = Promise.resolve();
  function addFab() {
    if ($(".ek-fab")) return;
    document.body.appendChild(el("button", { type: "button", class: "ek-fab", "data-ek-ui": "", "aria-label": "Open the admin panel", on: { click: enterEditor } }, ["⚙ Admin panel"]));
    var fl = $("footer"); if (fl && !$(".ek-flink")) fl.appendChild(el("p", { class: "ek-flink", "data-ek-ui": "" }, [el("button", { type: "button", on: { click: function () { window.scrollTo(0, 0); enterEditor(); } } }, ["⚙ Admin panel (editors only)"])]));
  }
  function toast(msg, bad) {
    var t = el("div", { class: "ek-toast" + (bad ? " bad" : ""), "data-ek-ui": "", role: "status", text: msg });
    document.body.appendChild(t); setTimeout(function () { t.classList.add("out"); }, 2600); setTimeout(function () { t.remove(); }, 3200);
  }
  function saveDraft(what) {
    draft.updatedAt = Date.now();
    var body = clone(draft); saving++; setStatus();
    wq = wq.then(function () { return S.save(body); }).then(function () {
      saving--; setStatus(); if (what) toast(what + " saved to draft");
    }, function (e) {
      saving--; setStatus(); if (e && e.status === 401) { sessionLost(); return; } toast("Could not save: " + ((e && e.code) || "error") + ". Your changes are still on screen.", true);
    });
    return wq;
  }

  function enterEditor() {
    if (ON || !canEdit) return;
    ON = true;
    if (location.hash === "#admin") location.hash = "home";
    document.body.classList.add("ek-on");
    buildBar();
    setStatus("Loading draft…");
    S.draft().catch(function (e) { if (e && e.status === 401) { ON = false; document.body.classList.remove("ek-on"); if (bar) bar.remove(); bar = null; sessionLost(); throw e; } return null; }).then(function (d) {
      draft = !isEmpty(d) ? d : clone(live); delete draft.publishedAt; draft.blocks = draft.blocks || {}; draft.pages = draft.pages || [];
      applyAll(draft);
      ORDER.forEach(addToolbar);
      setStatus(); syncPageSelect();
      if (MODE === "claude" && window.__assetsP === undefined) window.__assetsP = window.claude.use("assets").then(function (a) { assets = a; }, function () { });
    }).catch(function () { });
  }
  function exitEditor() {
    if (Object.keys(dirty).length) { modal("Leave the editor?", [el("p", { text: "You have " + Object.keys(dirty).length + " card(s) with unsaved changes. They will be lost." })], [["Stay", null], ["Leave without saving", doExit, "danger"]]); return; }
    doExit();
  }
  function doExit() {
    $$("[data-ek].ek-editing").forEach(function (b) { stopEdit(b.getAttribute("data-ek")); });
    dirty = {};
    $$(".ek-tb").forEach(function (t) { t.remove(); });
    if (bar) bar.remove(); if (drawer) drawer.remove(); bar = drawer = null;
    document.body.classList.remove("ek-on", "ek-preview");
    ON = false;
    applyAll(live);
  }

  function buildBar() {
    var sel = el("select", { id: "ekPage", "aria-label": "Open page", on: { change: function () { location.hash = this.value; } } });
    bar = el("div", { class: "ek-bar", "data-ek-ui": "" }, [
      el("div", { class: "ek-brand" }, [el("b", { text: "Kazi" }), " Site Editor"]),
      el("label", { class: "ek-pg" }, [el("span", { text: "Page" }), sel]),
      el("button", { type: "button", class: "ek-b", on: { click: function () { openDrawer("pages"); } } }, ["Pages"]),
      el("button", { type: "button", class: "ek-b", on: { click: function () { openDrawer("new"); } } }, ["+ New page"]),
      el("button", { type: "button", class: "ek-b", on: { click: function () { location.hash = "home"; openDrawer("hero"); } } }, ["Hero section"]),
      el("span", { class: "ek-status", id: "ekStatus", "aria-live": "polite" }),
      el("span", { class: "ek-sp" }),
      el("button", { type: "button", class: "ek-b", id: "ekPrev", "aria-pressed": "false", on: { click: togglePreview } }, ["Preview"]),
      MODE === "api" ? el("button", { type: "button", class: "ek-b", on: { click: accountDialog } }, ["Account"]) : null,
      el("button", { type: "button", class: "ek-b ek-pub", on: { click: publishDialog } }, ["Publish"]),
      el("button", { type: "button", class: "ek-b ek-x", "aria-label": "Exit editor", on: { click: exitEditor } }, ["Exit"])
    ]);
    document.body.appendChild(bar);
  }
  function syncPageSelect() {
    var sel = $("#ekPage"); if (!sel) return;
    var cur = location.hash.replace("#", "") || "home";
    var names = { home: "Home", about: "About Us", divisions: "Business Divisions", plant: "Production Plant", leadership: "Leadership & Team", gallery: "Gallery", insights: "Insights", contact: "Contact" };
    sel.textContent = "";
    var g1 = el("optgroup", { label: "Site pages" });
    BUILTIN.forEach(function (v) { g1.appendChild(el("option", { value: v, text: names[v] })); });
    sel.appendChild(g1);
    var cp = (draft && draft.pages) || [];
    if (cp.length) { var g2 = el("optgroup", { label: "Your pages" }); cp.forEach(function (p) { g2.appendChild(el("option", { value: p.slug, text: p.title || p.slug })); }); sel.appendChild(g2); }
    sel.value = cur;
  }
  function setStatus(msg) {
    var s = $("#ekStatus"); if (!s) return;
    var n = Object.keys(dirty).length;
    if (msg) { s.textContent = msg; return; }
    s.className = "ek-status" + (n ? " warn" : "");
    s.textContent = saving ? "Saving…" : n ? n + " unsaved card" + (n > 1 ? "s" : "") : draft && draft.updatedAt ? "Draft saved " + ago(draft.updatedAt) + (live.publishedAt ? " · live " + ago(live.publishedAt) : " · not published yet") : "No changes yet";
  }
  function togglePreview() {
    var on = document.body.classList.toggle("ek-preview");
    $("#ekPrev").setAttribute("aria-pressed", String(on)); $("#ekPrev").textContent = on ? "Back to editing" : "Preview";
  }

  /* ---- per-card toolbar: Edit, View, Save, Reset ---- */
  function addToolbar(key) {
    var B = BLOCKS[key]; if (!B || $(".ek-tb", B.el)) return;
    if (getComputedStyle(B.el).position === "static") B.el.classList.add("ek-rel");
    var tb = el("div", { class: "ek-tb", "data-ek-ui": "" }, [
      el("span", { class: "ek-dot", title: "Card status" }),
      el("button", { type: "button", "data-a": "edit", title: "Edit text and pictures" }, ["✎ Edit"]),
      el("button", { type: "button", "data-a": "view", title: "See it as visitors will" }, ["👁 View"]),
      el("button", { type: "button", "data-a": "save", title: "Save this card to the draft" }, ["Save"]),
      el("button", { type: "button", "data-a": "reset", title: "Restore the original text", "aria-label": "Restore original" }, ["↺"])
    ]);
    tb.addEventListener("click", function (e) {
      var b = e.target.closest("button"); e.preventDefault(); e.stopPropagation(); if (!b) return;
      var a = b.getAttribute("data-a");
      if (a === "edit") startEdit(key); else if (a === "view") stopEdit(key, true); else if (a === "save") saveBlock(key); else if (a === "reset") resetBlock(key);
    });
    B.el.insertBefore(tb, B.el.firstChild);
    markBlock(key);
  }
  function markBlock(key) {
    var B = BLOCKS[key], tb = B && $(".ek-tb", B.el); if (!tb) return;
    var st = dirty[key] ? "dirty" : draft.blocks[key] ? (JSON.stringify(draft.blocks[key]) === JSON.stringify((live.blocks || {})[key]) ? "live" : "draft") : "orig";
    tb.setAttribute("data-st", st);
    $(".ek-dot", tb).title = { dirty: "Unsaved changes", draft: "Saved in draft, not published", live: "Published", orig: "Original content" }[st];
  }
  function startEdit(key) {
    var B = BLOCKS[key]; B.el.classList.add("ek-editing");
    getUnits(B.el).forEach(function (u) { u.setAttribute("contenteditable", "true"); u.classList.add("ek-u"); u.setAttribute("spellcheck", "true"); });
    getImgs(B.el).forEach(function (im) { im.classList.add("ek-img"); im.setAttribute("title", "Click to change picture"); });
    var f = $(".ek-u", B.el); if (f) f.focus();
  }
  function stopEdit(key, view) {
    var B = BLOCKS[key]; if (!B) return;
    B.el.classList.remove("ek-editing");
    $$(".ek-u", B.el).forEach(function (u) { u.removeAttribute("contenteditable"); u.classList.remove("ek-u"); u.removeAttribute("spellcheck"); });
    $$(".ek-img", B.el).forEach(function (im) { im.classList.remove("ek-img"); im.removeAttribute("title"); });
    if (view) { B.el.classList.add("ek-flash"); setTimeout(function () { B.el.classList.remove("ek-flash"); }, 900); }
  }
  function saveBlock(key) {
    stopEdit(key);
    var st = readState(key);
    if (JSON.stringify(st) === JSON.stringify(ORIG[key])) delete draft.blocks[key]; else draft.blocks[key] = st;
    delete dirty[key]; markBlock(key);
    saveDraft("Card");
  }
  function resetBlock(key) {
    stopEdit(key); writeState(key, ORIG[key]);
    if (draft.blocks[key]) { delete draft.blocks[key]; saveDraft("Original text restored and"); }
    delete dirty[key]; markBlock(key); setStatus();
  }
  document.addEventListener("input", function (e) {
    if (!ON) return; var b = e.target.closest && e.target.closest("[data-ek]"); if (!b || !e.target.closest(".ek-u")) return;
    var k = b.getAttribute("data-ek"); dirty[k] = 1; markBlock(k); setStatus();
  });
  document.addEventListener("keydown", function (e) {
    var u = e.target.closest && e.target.closest(".ek-u"); if (!u) return;
    if (e.key === "Enter") { e.preventDefault(); if (/^(P|LI|DIV|BLOCKQUOTE)$/.test(u.tagName)) document.execCommand("insertLineBreak"); }
    if (e.key === "Escape") { var b = u.closest("[data-ek]"); stopEdit(b.getAttribute("data-ek")); }
  });
  document.addEventListener("paste", function (e) {
    var u = e.target.closest && e.target.closest(".ek-u"); if (!u) return;
    e.preventDefault(); var t = (e.clipboardData || window.clipboardData).getData("text/plain");
    document.execCommand("insertText", false, t);
  });
  /* while a card is being edited, its links and buttons do not fire */
  document.addEventListener("click", function (e) {
    if (!ON) return;
    var b = e.target.closest && e.target.closest(".ek-editing"); if (!b || e.target.closest("[data-ek-ui]")) return;
    e.preventDefault(); e.stopPropagation();
    var im = e.target.closest(".ek-img"); if (im) imageDialog(im.getAttribute("src"), im.getAttribute("alt"), function (src, alt) {
      im.removeAttribute("srcset"); im.setAttribute("src", src); im.setAttribute("alt", alt);
      var k = b.getAttribute("data-ek"); dirty[k] = 1; markBlock(k); setStatus();
    });
  }, true);

  /* ---- modal + image picker ---- */
  function modal(title, body, actions) {
    var close = function () { m.remove(); };
    var m = el("div", { class: "ek-modal", "data-ek-ui": "", role: "dialog", "aria-modal": "true", "aria-label": title }, [
      el("div", { class: "ek-mbox" }, [el("h3", { text: title })].concat(body).concat([
        el("div", { class: "ek-macts" }, actions.map(function (a) {
          return el("button", { type: "button", class: "ek-b" + (a[2] ? " ek-" + a[2] : ""), on: { click: function () { if (!a[1] || a[1]() !== false) close(); } } }, [a[0]]);
        }))])) ]);
    m.addEventListener("click", function (e) { if (e.target === m) close(); });
    m.addEventListener("keydown", function (e) {
      if (e.key === "Escape") close();
      if (e.key === "Enter" && e.target.tagName === "INPUT" && m.classList.contains("ek-login")) { e.preventDefault(); var bs = $$(".ek-macts .ek-b", m); if (bs.length) bs[bs.length - 1].click(); }
    });
    document.body.appendChild(m);
    var f = $("input,textarea,button", m); if (f) f.focus();
    return m;
  }
  function siteImages() {
    var seen = {}, out = [];
    $$("img").forEach(function (i) { var s = i.getAttribute("src") || ""; if (safeSrc(s) && !seen[s] && !/logo/.test(s)) { seen[s] = 1; out.push(s); } });
    return out.slice(0, 60);
  }
  function imageDialog(src, alt, done) {
    var cur = safeSrc(src);
    var prev = el("img", { class: "ek-iprev", src: cur || "assets/logo/logo-mark.png", alt: "" });
    var url = el("input", { type: "text", value: cur, placeholder: "assets/products/fmcg-01.jpg or upload", "aria-label": "Picture address" });
    var altI = el("input", { type: "text", value: alt || "", placeholder: "Describe the picture", "aria-label": "Picture description" });
    var msg = el("p", { class: "ek-note" });
    var file = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif", class: "ek-file", "aria-label": "Upload picture" });
    file.addEventListener("change", function () {
      var f = file.files && file.files[0]; if (!f) return;
      msg.textContent = "Uploading " + f.name + "…";
      S.upload(f).then(function (r) { url.value = r.url; prev.src = r.url; msg.textContent = "Uploaded."; }, function (e) { msg.textContent = "Upload failed (" + ((e && e.code) || "error") + ")."; });
    });
    url.addEventListener("input", function () { var s = safeSrc(url.value); if (s) prev.src = s; });
    var grid = el("div", { class: "ek-igrid" }, siteImages().map(function (s) {
      return el("button", { type: "button", title: s, on: { click: function () { url.value = s; prev.src = s; } } }, [el("img", { src: s, alt: "", loading: "lazy" })]);
    }));
    modal("Change picture", [
      el("div", { class: "ek-irow" }, [prev, el("div", null, [
        el("label", { class: "ek-f" }, [el("span", { text: "Upload a new picture" }), file]),
        el("label", { class: "ek-f" }, [el("span", { text: "Or picture address" }), url]),
        el("label", { class: "ek-f" }, [el("span", { text: "Description (alt text)" }), altI]), msg])]),
      el("p", { class: "ek-note", text: "Or pick one already on the site:" }), grid
    ], [["Cancel", null], ["Use this picture", function () {
      var s = safeSrc(url.value); if (!s) { msg.textContent = "Use an uploaded picture, a site picture (assets/…) or an https address."; return false; }
      done(s, altI.value.trim());
    }, "pri"]]);
  }

  /* ---- publish ---- */
  function publishDialog() {
    if (!draft) return;
    var n = Object.keys(dirty).length;
    var changedBlocks = Object.keys(draft.blocks || {}).filter(function (k) { return JSON.stringify(draft.blocks[k]) !== JSON.stringify((live.blocks || {})[k]); }).length
      + Object.keys(live.blocks || {}).filter(function (k) { return !(draft.blocks || {})[k]; }).length;
    var heroCh = JSON.stringify(draft.hero || null) !== JSON.stringify(live.hero || null);
    var pagesCh = JSON.stringify(draft.pages || []) !== JSON.stringify(live.pages || []);
    var list = el("ul", { class: "ek-ul" }, [
      el("li", { text: changedBlocks + " card" + (changedBlocks === 1 ? "" : "s") + " changed" }),
      el("li", { text: heroCh ? "Hero section changed" : "Hero section unchanged" }),
      el("li", { text: pagesCh ? "Pages changed (" + (draft.pages || []).length + " custom page" + ((draft.pages || []).length === 1 ? "" : "s") + ")" : "Pages unchanged" })
    ]);
    var body = [el("p", { text: "Visitors will see the draft once you publish." }), list];
    if (n) body.push(el("p", { class: "ek-warn", text: n + " card(s) have unsaved edits and will not be published. Save them first." }));
    modal("Publish the website", body, [
      ["Cancel", null],
      ["Discard draft", function () { discardDialog(); }, "ghost"],
      ["Publish now", doPublish, "pub"]
    ]);
  }
  function doPublish() {
    var body = clone(draft); body.publishedAt = Date.now(); delete body.updatedAt;
    setStatus("Publishing…");
    wq = wq.then(function () { return S.publish(body); }).then(function () {
      live = clone(body); ORDER.forEach(markBlock); setStatus(); toast("Published. Visitors now see the new content.");
    }, function (e) { setStatus(); if (e && e.status === 401) { sessionLost(); return; } toast("Publish failed: " + ((e && e.code) || "error"), true); });
  }
  function discardDialog() {
    setTimeout(function () {
      modal("Discard the draft?", [el("p", { text: "All saved draft changes go back to the published version. This cannot be undone." })], [["Keep draft", null], ["Discard", function () {
        draft = clone(live); delete draft.publishedAt; draft.blocks = draft.blocks || {}; draft.pages = draft.pages || [];
        dirty = {}; ORDER.forEach(function (k) { stopEdit(k); }); applyAll(draft); ORDER.forEach(markBlock); syncPageSelect(); if (drawer) openDrawer(drawer.dataset.view);
        saveDraft("Draft reset;");
      }, "danger"]]);
    }, 0);
  }

  /* ---------- 8. side drawer: hero, pages, page builder ---------- */
  function openDrawer(view, arg) {
    if (drawer) drawer.remove();
    drawer = el("aside", { class: "ek-drawer", "data-ek-ui": "", "data-view": view, "aria-label": "Editor panel" });
    var head = el("div", { class: "ek-dh" }, [el("h3", { text: { hero: "Hero section", pages: "Pages", new: "New page", page: "Page builder" }[view] }),
      el("button", { type: "button", class: "ek-b ek-x", "aria-label": "Close panel", on: { click: function () { drawer.remove(); drawer = null; } } }, ["✕"])]);
    var body = el("div", { class: "ek-db" });
    drawer.appendChild(head); drawer.appendChild(body);
    if (view === "hero") heroPanel(body); else if (view === "pages") pagesPanel(body); else if (view === "new") newPagePanel(body); else if (view === "page") pageBuilder(body, arg);
    document.body.appendChild(drawer);
  }
  function field(label, value, opts) {
    opts = opts || {};
    var inp = opts.area ? el("textarea", { rows: opts.rows || 3 }) : el("input", { type: "text" });
    inp.value = value || ""; if (opts.ph) inp.placeholder = opts.ph;
    var w = el("label", { class: "ek-f" }, [el("span", { text: label }), inp]);
    if (opts.hint) w.appendChild(el("small", { text: opts.hint }));
    w.input = inp; return w;
  }
  /* a collapsible card with Edit / View / Save */
  function pcard(title, onView, build, onSave) {
    var c = el("div", { class: "ek-pc" }), form = el("div", { class: "ek-pf", hidden: "" });
    var st = el("span", { class: "ek-pst" });
    var h = el("div", { class: "ek-pch" }, [el("b", { text: title }), st,
      el("button", { type: "button", class: "ek-sb", on: { click: function () { form.hidden = !form.hidden; this.textContent = form.hidden ? "✎ Edit" : "Close"; } } }, ["✎ Edit"]),
      el("button", { type: "button", class: "ek-sb", on: { click: onView } }, ["👁 View"]),
      el("button", { type: "button", class: "ek-sb ek-sv", on: { click: function () { onSave(); st.textContent = "Saved"; setTimeout(function () { st.textContent = ""; }, 1800); } } }, ["Save"])]);
    build(form, function () { st.textContent = "Unsaved"; });
    c.appendChild(h); c.appendChild(form); return c;
  }
  function heroPanel(body) {
    var h = clone(draft.hero || readHero() || HERO_DEFAULT); heroChanged = true;
    body.appendChild(el("p", { class: "ek-note", text: "Change the words, buttons and the four rotating stages of the home page hero. Use **double stars** for bold." }));
    function goHome() { if ((location.hash || "#home") !== "#home") location.hash = "home"; window.scrollTo({ top: 0, behavior: "smooth" }); }
    var main = {};
    body.appendChild(pcard("Headline & text", goHome, function (f, chg) {
      main.badge = field("Small label above", h.badge); main.h1a = field("Headline", h.h1a); main.h1b = field("Headline ending (in italics)", h.h1b);
      main.lead = field("Intro text", h.lead, { area: true, rows: 4 }); main.cta1 = field("First button", h.cta1); main.cta2 = field("Second button", h.cta2);
      Object.keys(main).forEach(function (k) { f.appendChild(main[k]); main[k].input.addEventListener("input", function () { h[k] = main[k].input.value; applyHero(h); chg(); }); });
    }, function () { draft.hero = clone(h); saveDraft("Hero"); }));
    (h.stages || []).forEach(function (s, i) {
      body.appendChild(pcard("Stage " + (i + 1) + ": " + (s.title || s.word), function () { goHome(); if (window.__heroGo) window.__heroGo(i); }, function (f, chg) {
        var w = field("Big rotating word", s.word), t = field("Stage title", s.title), x = field("Stage text", s.text, { area: true, rows: 2 });
        var pic = el("div", { class: "ek-pic" }, [el("img", { src: safeSrc(s.img) || "assets/logo/logo-mark.png", alt: "" }), el("button", { type: "button", class: "ek-sb", on: { click: function () {
          imageDialog(s.img, "", function (src) { s.img = src; $("img", pic).src = src; applyHero(h); chg(); });
        } } }, ["Change picture"])]);
        [w, t, x].forEach(function (fl) { f.appendChild(fl); });
        f.appendChild(pic);
        w.input.addEventListener("input", function () { s.word = w.input.value; applyHero(h); chg(); });
        t.input.addEventListener("input", function () { s.title = t.input.value; applyHero(h); chg(); });
        x.input.addEventListener("input", function () { s.text = x.input.value; applyHero(h); chg(); });
      }, function () { draft.hero = clone(h); saveDraft("Hero stage"); }));
    });
    body.appendChild(el("button", { type: "button", class: "ek-b ek-wide", on: { click: function () { h = clone(HERO_DEFAULT); delete draft.hero; applyHero(h); saveDraft("Original hero restored and"); openDrawer("hero"); } } }, ["Restore original hero"]));
  }
  function pagesPanel(body) {
    var names = { home: "Home", about: "About Us", divisions: "Business Divisions", plant: "Production Plant", leadership: "Leadership & Team", gallery: "Gallery", insights: "Insights", contact: "Contact" };
    body.appendChild(el("p", { class: "ek-note", text: "Open a page to edit it. On site pages, hover a card and use Edit, View and Save." }));
    var ul = el("div", { class: "ek-plist" });
    BUILTIN.forEach(function (v) {
      ul.appendChild(el("div", { class: "ek-pi" }, [el("span", { text: names[v] }), el("small", { text: "site page" }),
        el("button", { type: "button", class: "ek-sb", on: { click: function () { location.hash = v; } } }, ["Open"])]));
    });
    (draft.pages || []).forEach(function (p, i) {
      ul.appendChild(el("div", { class: "ek-pi" }, [el("span", { text: p.title || p.slug }), el("small", { text: "#" + p.slug + (p.nav === false ? " · hidden from menu" : "") }),
        el("button", { type: "button", class: "ek-sb", on: { click: function () { location.hash = p.slug; openDrawer("page", i); } } }, ["Edit"]),
        el("button", { type: "button", class: "ek-sb ek-del", "aria-label": "Delete page " + (p.title || p.slug), on: { click: function () {
          modal("Delete “" + (p.title || p.slug) + "”?", [el("p", { text: "The page is removed from the draft. Visitors keep seeing it until you publish." })], [["Cancel", null], ["Delete page", function () {
            draft.pages.splice(i, 1); renderPages(draft.pages); syncPageSelect(); saveDraft("Page deleted;"); openDrawer("pages");
          }, "danger"]]);
        } } }, ["Delete"])]));
    });
    body.appendChild(ul);
    body.appendChild(el("button", { type: "button", class: "ek-b ek-pri ek-wide", on: { click: function () { openDrawer("new"); } } }, ["+ Create a new page"]));
  }
  function newPagePanel(body) {
    var t = field("Page title", "", { ph: "e.g. Our Certifications" });
    var s = field("Web address", "", { ph: "our-certifications", hint: "Letters, numbers and dashes. The page opens at #address." });
    var sub = field("Short intro (optional)", "", { area: true, rows: 2 });
    var navC = el("input", { type: "checkbox", checked: "" });
    var tpl = el("select", null, [el("option", { value: "blank", text: "Blank page" }), el("option", { value: "about", text: "Text + picture" }), el("option", { value: "cards", text: "Three cards" })]);
    var msg = el("p", { class: "ek-warn" });
    var touched = false;
    t.input.addEventListener("input", function () { if (!touched) s.input.value = slugify(t.input.value); });
    s.input.addEventListener("input", function () { touched = true; });
    [t, s, sub, el("label", { class: "ek-f" }, [el("span", { text: "Start from" }), tpl]), el("label", { class: "ek-chk" }, [navC, " Show in the main menu"]), msg].forEach(function (x) { body.appendChild(x); });
    body.appendChild(el("button", { type: "button", class: "ek-b ek-pri ek-wide", on: { click: function () {
      var title = t.input.value.trim(), slug = slugify(s.input.value || title);
      if (!title) { msg.textContent = "Give the page a title."; return; }
      if (!slug || RESERVED.indexOf(slug) >= 0 || draft.pages.some(function (p) { return p.slug === slug; })) { msg.textContent = "That web address is taken. Choose another."; return; }
      var blocks = tpl.value === "about" ? [{ type: "heading", text: title }, { type: "text", text: "Write your text here." }, { type: "image", src: "assets/plant/p01.jpg", alt: "", caption: "" }]
        : tpl.value === "cards" ? [{ type: "heading", text: title }, { type: "cards", items: [{ title: "First", text: "Describe it here." }, { title: "Second", text: "Describe it here." }, { title: "Third", text: "Describe it here." }] }]
        : [{ type: "heading", text: title }, { type: "text", text: "Write your text here." }];
      draft.pages.push({ slug: slug, title: title, sub: sub.input.value.trim(), nav: navC.checked, blocks: blocks });
      renderPages(draft.pages); syncPageSelect(); saveDraft("New page");
      location.hash = slug; openDrawer("page", draft.pages.length - 1);
    } } }, ["Create page"]));
  }
  var BTYPES = { heading: "Heading", text: "Text", image: "Picture", button: "Button", cards: "Card grid" };
  function pageBuilder(body, idx) {
    var p = draft.pages[idx]; if (!p) { pagesPanel(body); return; }
    var work = clone(p);
    function rerender() { var tmp = clone(draft.pages); tmp[idx] = work; renderPages(tmp); }
    function commit(what) { draft.pages[idx] = clone(work); renderPages(draft.pages); syncPageSelect(); saveDraft(what); }
    function viewBlock(i) { location.hash = work.slug; setTimeout(function () { var b = $('#page-' + work.slug + ' [data-cpb="' + i + '"]'); if (b) { b.scrollIntoView({ behavior: "smooth", block: "center" }); b.classList.add("ek-flash"); setTimeout(function () { b.classList.remove("ek-flash"); }, 900); } }, 80); }
    body.appendChild(pcard("Page settings", function () { location.hash = work.slug; window.scrollTo({ top: 0, behavior: "smooth" }); }, function (f, chg) {
      var t = field("Title", work.title), sub = field("Short intro", work.sub, { area: true, rows: 2 }), nl = field("Menu label (optional)", work.navLabel || "");
      var nc = el("input", { type: "checkbox" }); nc.checked = work.nav !== false;
      [t, sub, nl, el("label", { class: "ek-chk" }, [nc, " Show in the main menu"])].forEach(function (x) { f.appendChild(x); });
      t.input.addEventListener("input", function () { work.title = t.input.value; rerender(); chg(); });
      sub.input.addEventListener("input", function () { work.sub = sub.input.value; rerender(); chg(); });
      nl.input.addEventListener("input", function () { work.navLabel = nl.input.value; rerender(); chg(); });
      nc.addEventListener("change", function () { work.nav = nc.checked; rerender(); chg(); });
    }, function () { commit("Page settings"); }));
    work.blocks.forEach(function (bl, i) {
      var c = pcard((i + 1) + ". " + BTYPES[bl.type], function () { viewBlock(i); }, function (f, chg) { blockForm(f, bl, function () { rerender(); chg(); }); }, function () { commit("Block"); });
      var mv = el("div", { class: "ek-mv" }, [
        el("button", { type: "button", class: "ek-sb", "aria-label": "Move up", disabled: i === 0 ? "" : null, on: { click: function () { var b = work.blocks.splice(i, 1)[0]; work.blocks.splice(i - 1, 0, b); commit("Order"); openDrawer("page", idx); } } }, ["↑"]),
        el("button", { type: "button", class: "ek-sb", "aria-label": "Move down", disabled: i === work.blocks.length - 1 ? "" : null, on: { click: function () { var b = work.blocks.splice(i, 1)[0]; work.blocks.splice(i + 1, 0, b); commit("Order"); openDrawer("page", idx); } } }, ["↓"]),
        el("button", { type: "button", class: "ek-sb ek-del", on: { click: function () { work.blocks.splice(i, 1); commit("Block removed;"); openDrawer("page", idx); } } }, ["Remove"])]);
      c.appendChild(mv); body.appendChild(c);
    });
    var add = el("div", { class: "ek-add" }, [el("span", { text: "Add a block:" })].concat(Object.keys(BTYPES).map(function (k) {
      return el("button", { type: "button", class: "ek-sb", on: { click: function () {
        var nb = { heading: { type: "heading", text: "New heading" }, text: { type: "text", text: "Write your text here." }, image: { type: "image", src: "", alt: "", caption: "" }, button: { type: "button", label: "Contact us", href: "#contact", style: "solid" }, cards: { type: "cards", items: [{ title: "Title", text: "Text" }, { title: "Title", text: "Text" }, { title: "Title", text: "Text" }] } }[k];
        work.blocks.push(nb); commit("Block added;"); openDrawer("page", idx); viewBlock(work.blocks.length - 1);
      } } }, ["+ " + BTYPES[k]]);
    })));
    body.appendChild(add);
  }
  function blockForm(f, bl, chg) {
    function bind(fl, key, obj) { obj = obj || bl; f.appendChild(fl); fl.input.addEventListener("input", function () { obj[key] = fl.input.value; chg(); }); }
    function picBtn(obj, key) {
      var pic = el("div", { class: "ek-pic" }, [el("img", { src: safeSrc(obj[key]) || "assets/logo/logo-mark.png", alt: "" }), el("button", { type: "button", class: "ek-sb", on: { click: function () {
        imageDialog(obj[key], obj.alt || "", function (src, alt) { obj[key] = src; if ("alt" in obj) obj.alt = alt; $("img", pic).src = src; chg(); });
      } } }, ["Choose picture"])]);
      return pic;
    }
    if (bl.type === "heading") bind(field("Heading", bl.text), "text");
    else if (bl.type === "text") bind(field("Text", bl.text, { area: true, rows: 6, hint: "Empty line = new paragraph. **double stars** = bold." }), "text");
    else if (bl.type === "image") { f.appendChild(picBtn(bl, "src")); bind(field("Caption (optional)", bl.caption), "caption"); }
    else if (bl.type === "button") {
      bind(field("Button text", bl.label), "label");
      bind(field("Link", bl.href, { hint: "#contact, #about, another page #address, or https://…" }), "href");
      var sty = el("select", null, [el("option", { value: "solid", text: "Filled" }), el("option", { value: "out", text: "Outline" })]); sty.value = bl.style || "solid";
      sty.addEventListener("change", function () { bl.style = sty.value; chg(); });
      f.appendChild(el("label", { class: "ek-f" }, [el("span", { text: "Style" }), sty]));
    } else if (bl.type === "cards") {
      (bl.items || []).forEach(function (it, j) {
        var box = el("fieldset", { class: "ek-fs" }, [el("legend", { text: "Card " + (j + 1) })]);
        f.appendChild(box);
        var sub = { appendChild: function (x) { box.appendChild(x); } };
        [["Small label (optional)", "badge"], ["Title", "title"]].forEach(function (d) { var fl = field(d[0], it[d[1]]); box.appendChild(fl); fl.input.addEventListener("input", function () { it[d[1]] = fl.input.value; chg(); }); });
        var tx = field("Text", it.text, { area: true, rows: 3 }); box.appendChild(tx); tx.input.addEventListener("input", function () { it.text = tx.input.value; chg(); });
        box.appendChild(picBtn(it, "img"));
        box.appendChild(el("button", { type: "button", class: "ek-sb ek-del", on: { click: function () { bl.items.splice(j, 1); chg(); box.remove(); } } }, ["Remove card"]));
        void sub;
      });
      f.appendChild(el("button", { type: "button", class: "ek-sb", on: { click: function () { bl.items.push({ title: "Title", text: "Text" }); chg(); var host = f; host.textContent = ""; blockForm(host, bl, chg); host.hidden = false; } } }, ["+ Add card"]));
    }
  }
})();
