// Website editor for board members at /admin/. Signs in with an emailed code and edits the
// Google Sheet through the admin actions in google-apps-script/Code.gs.
(function () {
  var app = document.getElementById("admin-app");
  if (!app) return;

  var meta = document.querySelector('meta[name="duaami-content-api"]');
  var API = meta ? meta.content : "";
  var SESSION_KEY = "duaami-admin-session";
  var EMAIL_KEY = "duaami-admin-email";

  // The column the server uses to confirm it is changing the row the editor loaded.
  var KEY_COLUMN = { news: "Title", events: "Title", gallery: "Album", board: "Name", members: "Name", applications: "Name" };

  var state = { session: null, rows: null, loadedAt: 0, codeEmail: "", flash: null, dirty: false };

  // ---- Helpers ----------------------------------------------------------

  var esc = function (s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  };

  var pad = function (n) { return String(n).padStart(2, "0"); };
  var today = function () {
    var d = new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  };
  var longDate = function (iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?/.exec(iso || "");
    if (!m) return "";
    var d = new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
    var text = d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
    return m[4] ? text + " at " + d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : text;
  };
  var plural = function (n, word) { return n + " " + word + (n === 1 ? "" : "s"); };

  var driveId = function (link) {
    var s = String(link || "");
    var m = s.match(/\/(?:d|folders)\/([\w-]{20,})/) || s.match(/[?&]id=([\w-]{20,})/);
    return m ? m[1] : "";
  };
  var imageUrl = function (value) {
    if (!value) return "";
    if (/(drive|docs)\.google\.com/.test(value)) {
      var id = driveId(value);
      return id ? "https://lh3.googleusercontent.com/d/" + id + "=w600" : "";
    }
    return value;
  };

  var find = function (section, row) {
    return (state.rows[section] || []).filter(function (r) { return r._row === row; })[0] || null;
  };
  var keyOf = function (section, record) { return record ? record[KEY_COLUMN[section]] : ""; };

  var setStatus = function (el, type, text) {
    if (!el) return;
    el.className = "admin-status " + type;
    el.textContent = text;
  };
  var setFlash = function (type, text) { state.flash = { type: type, text: text }; };

  var busy = function (button, text) {
    var original = button.textContent;
    button.disabled = true;
    button.textContent = text;
    return function () {
      button.disabled = false;
      button.textContent = original;
    };
  };

  var go = function (hash) {
    if (location.hash === hash || (!location.hash && hash === "#/")) render();
    else location.hash = hash;
  };

  var show = function (html, keepScroll) {
    var flash = state.flash
      ? '<p class="admin-flash ' + state.flash.type + '" role="alert">' + esc(state.flash.text) + "</p>"
      : "";
    state.flash = null;
    app.innerHTML = flash + html;
    if (!keepScroll) window.scrollTo(0, 0);
  };

  try { state.session = JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch (err) { /* storage unavailable */ }
  var saveSession = function (session) {
    state.session = session;
    try {
      if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      else localStorage.removeItem(SESSION_KEY);
    } catch (err) { /* storage unavailable */ }
  };

  // ---- Server -----------------------------------------------------------

  var api = function (action, params) {
    var body = new URLSearchParams(params || {});
    body.set("action", action);
    if (state.session) body.set("token", state.session.token);
    return fetch(API, { method: "POST", body: body })
      .then(function (res) { return res.json(); }, function () {
        throw new Error("Could not reach the website. Please check your internet connection and try again.");
      })
      .then(function (res) {
        if (res.ok) return res;
        if (res.signedOut) {
          saveSession(null);
          state.rows = null;
        }
        var err = new Error(res.error || "Something went wrong. Please try again.");
        err.signedOut = res.signedOut;
        err.stale = res.stale;
        throw err;
      });
  };

  var handleError = function (err, statusEl, section) {
    if (err.signedOut) {
      state.dirty = false;
      setFlash("error", err.message);
      render();
    } else if (err.stale) {
      state.dirty = false;
      setFlash("error", err.message);
      state.rows = null;
      go("#/" + (section || ""));
      loadAll();
    } else if (statusEl) {
      setStatus(statusEl, "error", err.message);
    } else {
      setFlash("error", err.message);
      render();
    }
  };

  var loadAll = function () {
    return api("load")
      .then(function (res) {
        state.rows = res.rows;
        state.session.admin = res.admin;
        saveSession(state.session);
        state.loadedAt = Date.now();
        render();
      })
      .catch(function (err) {
        if (err.signedOut) return handleError(err);
        show(
          '<div class="admin-card"><p class="admin-status error">' + esc(err.message) + "</p>" +
          '<button class="btn btn-gold btn-big" type="button" data-action="reload">Try again</button></div>'
        );
      });
  };

  // ---- Sections ---------------------------------------------------------

  var visibleField = function (label) { return { key: "Hidden", label: label, type: "visible" }; };
  var byDateDesc = function (rows) {
    return rows.sort(function (a, b) { return String(b.Date).localeCompare(String(a.Date)); });
  };

  var SECTIONS = {
    news: {
      title: "News",
      noun: "news article",
      addLabel: "Write a news article",
      intro: "Articles appear on the News page and the home page, newest first.",
      empty: "No news articles yet.",
      thumbs: true,
      thumb: function (r) { return imageUrl(r.Image); },
      sort: byDateDesc,
      line1: function (r) { return r.Title; },
      line2: function (r) { return longDate(r.Date); },
      fields: [
        { key: "Title", label: "Headline", type: "text", required: true },
        { key: "Date", label: "Date", type: "date", required: true, defaultToday: true },
        { key: "Summary", label: "Short summary", type: "textarea", rows: 3, help: "One or two sentences shown on the News page and the home page." },
        { key: "Article", label: "Full article", type: "textarea", rows: 14, help: "Leave an empty line between paragraphs. Web addresses become links automatically." },
        { key: "Image", label: "Photo", type: "image" },
        visibleField("Show this article on the website"),
      ],
    },
    events: {
      title: "Events",
      noun: "event",
      addLabel: "Add an event",
      intro: "Events move from “Upcoming” to “Past events” by themselves after their date.",
      empty: "No events yet.",
      thumbs: true,
      thumb: function (r) { return imageUrl(r.Image); },
      sort: byDateDesc,
      line1: function (r) { return r.Title; },
      line2: function (r) {
        return longDate(r.Date) + ((r["End date"] || r.Date) >= today() ? " — upcoming" : " — past event");
      },
      fields: [
        { key: "Title", label: "Event name", type: "text", required: true },
        { key: "Date", label: "Date", type: "date", required: true },
        { key: "End date", label: "End date", type: "date", help: "Only needed if the event lasts more than one day." },
        { key: "Time", label: "Time", type: "text", placeholder: "e.g. 6:00 PM – 9:00 PM" },
        { key: "Location", label: "Place", type: "text", placeholder: "e.g. Troy Community Center, 3179 Livernois Rd, Troy" },
        { key: "Summary", label: "Short description", type: "textarea", rows: 3, help: "One or two sentences shown in the events list." },
        { key: "Details", label: "Full details", type: "textarea", rows: 8, help: "Program, parking, what to bring and so on. Leave an empty line between paragraphs." },
        { key: "Image", label: "Photo or flyer", type: "image" },
        { key: "RSVP link", label: "RSVP link", type: "url", placeholder: "https://", help: "Optional. A web address where people can sign up, such as a Google Form." },
        visibleField("Show this event on the website"),
      ],
    },
    gallery: {
      title: "Photo gallery",
      noun: "album",
      addLabel: "Create a new album",
      createLabel: "Create album, then add photos",
      intro: "Each album groups the photos from one event.",
      empty: "No albums yet.",
      thumbs: true,
      thumb: function (r) { return r._photos && r._photos[0] ? r._photos[0].thumb : ""; },
      sort: byDateDesc,
      line1: function (r) { return r.Album; },
      line2: function (r) {
        var n = (r._photos || []).length;
        return (r.Date ? longDate(r.Date) + " — " : "") + plural(n, "photo");
      },
      fields: [
        { key: "Album", label: "Album name", type: "text", required: true, placeholder: "e.g. Victory Day Dinner 2026" },
        { key: "Date", label: "Date of the event", type: "date" },
        { key: "Description", label: "Description", type: "textarea", rows: 3 },
        visibleField("Show this album on the website"),
      ],
    },
    board: {
      title: "Board members",
      noun: "board member",
      addLabel: "Add a board member",
      intro: "Board members appear on the website in this order. Use Up and Down to change the order.",
      empty: "No board members yet.",
      thumbs: true,
      orderable: true,
      thumb: function (r) { return imageUrl(r.Photo); },
      line1: function (r) { return r.Name; },
      line2: function (r) { return r.Position; },
      fields: [
        { key: "Name", label: "Full name", type: "text", required: true },
        { key: "Position", label: "Position", type: "text", placeholder: "e.g. Treasurer" },
        { key: "Photo", label: "Photo", type: "image" },
        { key: "Department", label: "Department at Dhaka University", type: "text" },
        { key: "Session", label: "Session", type: "text", placeholder: "e.g. 1998–99" },
        { key: "Profession", label: "Profession", type: "text" },
        { key: "Bio", label: "Short biography", type: "textarea", rows: 4 },
      ],
    },
    members: {
      title: "Members directory",
      noun: "member",
      addLabel: "Add a member",
      intro: "The public list of members on the Members page.",
      empty: "No members yet.",
      thumbs: false,
      sort: function (rows) { return rows.sort(function (a, b) { return a.Name.localeCompare(b.Name); }); },
      line1: function (r) { return r.Name; },
      line2: function (r) {
        return [r.Department, r.Session, r.City].filter(Boolean).join(" · ");
      },
      fields: [
        { key: "Name", label: "Full name", type: "text", required: true },
        { key: "Department", label: "Department", type: "text" },
        { key: "Session", label: "Session", type: "text", placeholder: "e.g. 1998–99" },
        { key: "Hall", label: "Hall", type: "text" },
        { key: "City", label: "City in Michigan", type: "text" },
        { key: "Profession", label: "Profession", type: "text" },
        { key: "Photo", label: "Photo", type: "image" },
        visibleField("List this person in the public members directory"),
      ],
    },
    applications: {
      title: "Membership applications",
      noun: "application",
      intro: "Sent from the Membership page. These are private and never shown on the website.",
      empty: "No applications yet.",
      thumbs: false,
      sort: function (rows) { return rows.sort(function (a, b) { return String(b.Submitted).localeCompare(String(a.Submitted)); }); },
      line1: function (r) { return r.Name; },
      line2: function (r) { return "Sent " + longDate(r.Submitted) + (r.Email ? " · " + r.Email : ""); },
    },
  };

  var statusBadge = function (status) {
    var s = status || "New";
    return '<em class="badge badge-' + esc(s.toLowerCase()) + '">' + esc(s) + "</em>";
  };

  // ---- Views ------------------------------------------------------------

  var topBar = function () {
    var admin = (state.session && state.session.admin) || {};
    return (
      '<div class="admin-bar">' +
        "<span>Signed in as <strong>" + esc(admin.name || admin.email) + "</strong></span>" +
        '<span class="admin-bar-links">' +
          '<a href="/" target="_blank" rel="noopener">View the website</a>' +
          '<button type="button" class="link-button" data-action="sign-out">Sign out</button>' +
        "</span>" +
      "</div>"
    );
  };
  var backLink = function (hash, text) {
    return '<a class="admin-back" href="' + hash + '">&larr; ' + esc(text) + "</a>";
  };

  var renderNotConnected = function () {
    show(
      '<div class="admin-card"><h2>The editor is not connected yet</h2>' +
      "<p>The website owner still needs to connect the Google Sheet. Please check back soon.</p></div>"
    );
  };

  var renderLogin = function () {
    if (!state.codeEmail) {
      var remembered = "";
      try { remembered = localStorage.getItem(EMAIL_KEY) || ""; } catch (err) { /* storage unavailable */ }
      show(
        '<form class="admin-card admin-login" data-form="email">' +
          "<h2>Sign in to edit the website</h2>" +
          "<p>Type your email address and we will email you a 6-digit code. No password is needed.</p>" +
          '<label class="admin-label" for="admin-email">Your email address</label>' +
          '<input class="admin-input" id="admin-email" type="email" name="email" required autocomplete="email" value="' + esc(remembered) + '">' +
          '<button class="btn btn-gold btn-big" type="submit">Email me a code</button>' +
          '<p class="admin-status" role="status"></p>' +
        "</form>"
      );
      var input = app.querySelector("#admin-email");
      if (!input.value) input.focus();
      return;
    }
    show(
      '<form class="admin-card admin-login" data-form="code">' +
        "<h2>Check your email</h2>" +
        "<p>We sent a 6-digit code to <strong>" + esc(state.codeEmail) + "</strong>. " +
        "It can take a minute to arrive. If you don’t see it, look in your spam or junk folder.</p>" +
        '<label class="admin-label" for="admin-code">Type the 6-digit code</label>' +
        '<input class="admin-input admin-code" id="admin-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required>' +
        '<button class="btn btn-gold btn-big" type="submit">Sign in</button>' +
        '<p class="admin-status" role="status"></p>' +
        '<p class="admin-login-links">' +
          '<button type="button" class="link-button" data-action="resend">Send me a new code</button>' +
          '<button type="button" class="link-button" data-action="change-email">Use a different email address</button>' +
        "</p>" +
      "</form>"
    );
    app.querySelector("#admin-code").focus();
  };

  var renderHome = function (keepScroll) {
    var r = state.rows;
    var newApps = r.applications.filter(function (a) { return !a.Status || a.Status === "New"; }).length;
    var upcoming = r.events.filter(function (e) { return (e["End date"] || e.Date) >= today(); }).length;
    var tile = function (section, title, detail, highlight) {
      return (
        '<a class="admin-tile' + (highlight ? " highlight" : "") + '" href="#/' + section + '">' +
          "<strong>" + title + "</strong><span>" + detail + "</span>" +
        "</a>"
      );
    };
    show(
      topBar() +
      '<h2 class="admin-title">What would you like to update?</h2>' +
      '<div class="admin-tiles">' +
        tile("news", "News", plural(r.news.length, "article")) +
        tile("events", "Events", upcoming + " upcoming") +
        tile("gallery", "Photo gallery", plural(r.gallery.length, "album")) +
        tile("board", "Board members", plural(r.board.length, "person").replace("persons", "people")) +
        tile("members", "Members directory", plural(r.members.length, "member")) +
        tile("applications", "Membership applications", newApps ? newApps + " new — please review" : "No new applications", newApps > 0) +
      "</div>",
      keepScroll
    );
    if (Date.now() - state.loadedAt > 60000) {
      state.loadedAt = Date.now();
      api("load").then(function (res) {
        state.rows = res.rows;
        if (!location.hash.replace(/^#\/?/, "")) renderHome(true);
      }).catch(function () { /* keep showing what we have */ });
    }
  };

  var renderList = function (section, keepScroll) {
    var s = SECTIONS[section];
    var rows = state.rows[section].slice();
    if (s.sort) s.sort(rows);
    var items = rows.map(function (r, i) {
      var href = "#/" + section + "/" + r._row;
      var thumb = s.thumbs ? s.thumb(r) : "";
      var hidden = r.Hidden === true;
      var search = [s.line1(r), s.line2(r)].join(" ").toLowerCase();
      return (
        '<li class="admin-item' + (hidden ? " is-hidden" : "") + '" data-search="' + esc(search) + '">' +
          (s.thumbs ? '<span class="admin-thumb">' + (thumb ? '<img src="' + esc(thumb) + '" alt="" loading="lazy">' : "") + "</span>" : "") +
          '<a class="admin-item-main" href="' + href + '">' +
            "<strong>" + esc(s.line1(r)) + "</strong>" +
            "<span>" + esc(s.line2(r)) + "</span>" +
            (hidden ? '<em class="badge badge-hidden">Not shown on the website</em>' : "") +
            (section === "applications" ? statusBadge(r.Status) : "") +
          "</a>" +
          (s.orderable
            ? '<span class="admin-move">' +
                '<button type="button" class="btn btn-plain btn-small" data-action="move" data-direction="up" data-row="' + r._row + '"' + (i === 0 ? " disabled" : "") + ">&uarr; Up</button>" +
                '<button type="button" class="btn btn-plain btn-small" data-action="move" data-direction="down" data-row="' + r._row + '"' + (i === rows.length - 1 ? " disabled" : "") + ">&darr; Down</button>" +
              "</span>"
            : "") +
          '<a class="btn btn-navy" href="' + href + '">' + (section === "applications" ? "Open" : "Edit") + "</a>" +
        "</li>"
      );
    });
    show(
      topBar() + backLink("#/", "Back to the menu") +
      '<div class="admin-list-head">' +
        "<div><h2>" + esc(s.title) + '</h2><p class="muted">' + esc(s.intro) + "</p></div>" +
        (s.addLabel ? '<a class="btn btn-gold btn-big" href="#/' + section + '/new">+ ' + esc(s.addLabel) + "</a>" : "") +
      "</div>" +
      (rows.length > 8
        ? '<label class="admin-label" for="admin-search">Find</label>' +
          '<input class="admin-input admin-search" id="admin-search" type="search" placeholder="Type a name to find it" data-admin-search>'
        : "") +
      (rows.length
        ? '<ul class="admin-items" data-section="' + section + '">' + items.join("") + "</ul>"
        : '<p class="empty">' + esc(s.empty) + "</p>"),
      keepScroll
    );
  };

  var fieldHtml = function (f, record) {
    var value = record ? record[f.key] : f.defaultToday ? today() : "";
    var id = "field-" + f.key.toLowerCase().replace(/\W+/g, "-");
    if (f.type === "visible") {
      var checked = !record || record[f.key] !== true;
      return (
        '<label class="admin-check"><input type="checkbox" name="' + esc(f.key) + '"' + (checked ? " checked" : "") + "> " +
        esc(f.label) + "</label>"
      );
    }
    var label =
      '<label class="admin-label" for="' + id + '">' + esc(f.label) +
      (f.required ? ' <span class="required">(required)</span>' : "") + "</label>" +
      (f.help ? '<p class="admin-help">' + esc(f.help) + "</p>" : "");
    if (f.type === "image") {
      var url = imageUrl(value);
      return (
        '<div class="admin-field" data-image-field>' +
          '<span class="admin-label">' + esc(f.label) + "</span>" +
          '<div class="image-picker">' +
            '<div class="image-preview" data-image-preview>' + (url ? '<img src="' + esc(url) + '" alt="">' : "<span>No photo</span>") + "</div>" +
            '<div class="image-buttons">' +
              '<label class="btn btn-navy"><span data-image-label>' + (value ? "Change photo" : "Choose a photo") + "</span>" +
                '<input type="file" accept="image/*" class="visually-hidden" data-image-input></label>' +
              '<button type="button" class="btn btn-plain" data-action="remove-image"' + (value ? "" : " hidden") + ">Remove photo</button>" +
            "</div>" +
          "</div>" +
          '<input type="hidden" name="' + esc(f.key) + '" value="' + esc(value) + '">' +
          '<p class="admin-status" role="status" data-image-status></p>' +
        "</div>"
      );
    }
    var control = f.type === "textarea"
      ? '<textarea class="admin-input" id="' + id + '" name="' + esc(f.key) + '" rows="' + (f.rows || 4) + '">' + esc(value) + "</textarea>"
      : '<input class="admin-input" id="' + id + '" name="' + esc(f.key) + '" type="' + (f.type || "text") + '" value="' + esc(value) + '"' +
        (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : "") + ">";
    return '<div class="admin-field">' + label + control + "</div>";
  };

  var photoGrid = function (album) {
    var photos = album._photos || [];
    if (!photos.length) return '<p class="empty">No photos in this album yet.</p>';
    return photos.map(function (p) {
      return (
        "<figure>" +
          '<img src="' + esc(p.thumb) + '" alt="" loading="lazy">' +
          '<button type="button" class="btn btn-plain btn-small" data-action="delete-photo" data-id="' + esc(p.id) + '">Remove</button>' +
        "</figure>"
      );
    }).join("");
  };

  var albumPhotosHtml = function (album) {
    return (
      '<section class="admin-card" data-album data-row="' + album._row + '">' +
        "<h2>Photos in this album</h2>" +
        '<p class="muted">You can choose many photos at once. They appear on the Gallery page right away.</p>' +
        '<label class="btn btn-gold btn-big">+ Add photos' +
          '<input type="file" accept="image/*" multiple class="visually-hidden" data-album-input></label>' +
        '<p class="admin-status" role="status" data-album-status></p>' +
        '<div class="admin-photos" data-album-photos>' + photoGrid(album) + "</div>" +
      "</section>"
    );
  };

  var renderEdit = function (section, row) {
    var s = SECTIONS[section];
    var record = row ? find(section, row) : null;
    if (row && !record) {
      setFlash("error", "That item could not be found. Someone may have deleted it.");
      return go("#/" + section);
    }
    show(
      topBar() + backLink("#/" + section, "Back to " + s.title) +
      '<form class="admin-card admin-form" data-form="edit" data-section="' + section + '" data-row="' + (row || "") + '" novalidate>' +
        "<h2>" + esc(record ? "Edit " + s.noun : s.addLabel) + "</h2>" +
        s.fields.map(function (f) { return fieldHtml(f, record); }).join("") +
        '<div class="admin-actions">' +
          '<button class="btn btn-gold btn-big" type="submit">' + esc(record ? "Save changes" : s.createLabel || "Save") + "</button>" +
          '<a class="btn btn-plain" href="#/' + section + '">Cancel</a>' +
        "</div>" +
        '<p class="admin-status" role="status" data-save-status></p>' +
        (record
          ? '<div class="admin-danger"><button type="button" class="btn btn-danger" data-action="delete">Delete this ' + esc(s.noun) + "</button></div>"
          : "") +
      "</form>" +
      (section === "gallery" && record ? albumPhotosHtml(record) : "")
    );
  };

  var renderApplication = function (row, keepScroll) {
    var a = find("applications", row);
    if (!a) {
      setFlash("error", "That application could not be found.");
      return go("#/applications");
    }
    var detail = function (label, html) {
      return html ? "<div><dt>" + label + "</dt><dd>" + html + "</dd></div>" : "";
    };
    var approved = a.Status === "Approved";
    var paid = a.Paid === true;
    show(
      topBar() + backLink("#/applications", "Back to applications") +
      '<div class="admin-card" data-application data-row="' + a._row + '">' +
        "<h2>" + esc(a.Name) + "</h2>" +
        "<p>" + statusBadge(a.Status) + " Sent " + esc(longDate(a.Submitted)) + "</p>" +
        '<dl class="admin-details">' +
          detail("Email", a.Email ? '<a href="mailto:' + esc(a.Email) + '">' + esc(a.Email) + "</a>" : "") +
          detail("Phone", a.Phone ? '<a href="tel:' + esc(a.Phone) + '">' + esc(a.Phone) + "</a>" : "") +
          detail("City", esc(a.City)) +
          detail("Profession", esc(a.Profession)) +
          detail("Department", esc(a.Department)) +
          detail("Session", esc(a.Session)) +
          detail("Degree", esc(a.Degree)) +
          detail("Hall", esc(a.Hall)) +
          detail("Public directory", a["List in directory"] === true ? "Yes, list me" : "No, keep me private") +
          detail("Message", a.Message ? '<span class="pre">' + esc(a.Message) + "</span>" : "") +
        "</dl>" +
        '<label class="admin-check"><input type="checkbox" data-paid' + (paid ? " checked" : "") + "> Membership fee has been paid</label>" +
        (!approved && !paid
          ? '<p class="admin-help">Tick “Membership fee has been paid” first. Members appear on the website only after they have paid.</p>'
          : "") +
        '<div class="admin-actions">' +
          (approved
            ? '<p class="admin-status success">Approved and added to the members list.</p>'
            : '<button class="btn btn-gold btn-big" type="button" data-action="approve"' + (paid ? "" : " disabled") + ">Approve and add to members</button>") +
          (!a.Status || a.Status === "New" ? '<button class="btn btn-plain" type="button" data-action="decline">Decline</button>' : "") +
        "</div>" +
        '<p class="admin-status" role="status" data-save-status></p>' +
      "</div>",
      keepScroll
    );
  };

  var render = function () {
    if (!API) return renderNotConnected();
    if (!state.session) return renderLogin();
    if (!state.rows) {
      show(topBar() + '<p class="loading"><span class="spinner" aria-hidden="true"></span>Loading…</p>');
      return;
    }
    var parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
    var section = parts[0] || "";
    var id = parts[1] || "";
    if (!section) return renderHome();
    if (!SECTIONS[section]) return go("#/");
    if (!id) return renderList(section);
    if (section === "applications") return renderApplication(+id);
    return renderEdit(section, id === "new" ? null : +id);
  };

  // ---- Photos -----------------------------------------------------------

  var resizeImage = function (file, maxSize) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var scale = Math.min(1, maxSize / Math.max(img.naturalWidth, img.naturalHeight));
        var canvas = document.createElement("canvas");
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        var ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL("image/jpeg", 0.85).split(",")[1]);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error("“" + file.name + "” could not be opened. Please choose a JPG or PNG photo."));
      };
      img.src = url;
    });
  };
  var jpgName = function (name) { return String(name || "photo").replace(/\.[^.]+$/, "") + ".jpg"; };

  var uploadImage = function (input) {
    var file = input.files[0];
    if (!file) return;
    var field = input.closest("[data-image-field]");
    var status = field.querySelector("[data-image-status]");
    var submit = input.form.querySelector('[type="submit"]');
    submit.disabled = true;
    setStatus(status, "info", "Uploading the photo… please wait.");
    resizeImage(file, 1600)
      .then(function (data) {
        return api("upload", { filename: jpgName(file.name), mimetype: "image/jpeg", data: data });
      })
      .then(function (res) {
        field.querySelector('input[type="hidden"]').value = res.photo.link;
        field.querySelector("[data-image-preview]").innerHTML = '<img src="' + esc(URL.createObjectURL(file)) + '" alt="">';
        field.querySelector("[data-image-label]").textContent = "Change photo";
        field.querySelector('[data-action="remove-image"]').hidden = false;
        state.dirty = true;
        setStatus(status, "success", "Photo uploaded. Press “Save” below to keep it.");
      })
      .catch(function (err) { handleError(err, status); })
      .then(function () {
        submit.disabled = false;
        input.value = "";
      });
  };

  var refreshPhotoGrid = function (row) {
    var album = find("gallery", row);
    var grid = app.querySelector("[data-album-photos]");
    if (album && grid) grid.innerHTML = photoGrid(album);
  };

  var uploadAlbumPhotos = function (input) {
    var files = Array.prototype.slice.call(input.files);
    if (!files.length) return;
    var row = +input.closest("[data-album]").dataset.row;
    var status = app.querySelector("[data-album-status]");
    var label = input.closest("label");
    label.classList.add("is-busy");
    var i = 0;
    var next = function () {
      if (i >= files.length) {
        setStatus(status, "success", files.length === 1 ? "The photo was added." : files.length + " photos were added.");
        return;
      }
      setStatus(status, "info", "Uploading photo " + (i + 1) + " of " + files.length + "… please keep this page open.");
      var album = find("gallery", row);
      return resizeImage(files[i], 2000)
        .then(function (data) {
          return api("upload", {
            filename: jpgName(files[i].name),
            mimetype: "image/jpeg",
            data: data,
            album_row: row,
            album_key: keyOf("gallery", album),
          });
        })
        .then(function (res) {
          state.rows.gallery = res.rows.gallery;
          refreshPhotoGrid(row);
          i += 1;
          return next();
        });
    };
    next()
      .catch(function (err) { handleError(err, status, "gallery"); })
      .then(function () {
        label.classList.remove("is-busy");
        input.value = "";
      });
  };

  // ---- Actions ----------------------------------------------------------

  var submitEmail = function (form) {
    var status = form.querySelector(".admin-status");
    var email = form.elements.email.value.trim();
    if (!email) return setStatus(status, "error", "Please type your email address.");
    var done = busy(form.querySelector('[type="submit"]'), "Sending…");
    api("request_code", { email: email })
      .then(function () {
        try { localStorage.setItem(EMAIL_KEY, email); } catch (err) { /* storage unavailable */ }
        state.codeEmail = email;
        render();
      })
      .catch(function (err) {
        done();
        setStatus(status, "error", err.message);
      });
  };

  var submitCode = function (form) {
    var status = form.querySelector(".admin-status");
    var code = form.elements.code.value.replace(/\D/g, "");
    if (code.length !== 6) return setStatus(status, "error", "The code has 6 numbers. Please check the email and try again.");
    var done = busy(form.querySelector('[type="submit"]'), "Signing in…");
    api("verify_code", { email: state.codeEmail, code: code })
      .then(function (res) {
        saveSession({ token: res.token, admin: res.admin });
        state.codeEmail = "";
        state.rows = null;
        if (location.hash) history.replaceState(null, "", location.pathname);
        render();
        loadAll();
      })
      .catch(function (err) {
        done();
        setStatus(status, "error", err.message);
      });
  };

  var submitEdit = function (form) {
    var section = form.dataset.section;
    var s = SECTIONS[section];
    var row = form.dataset.row ? +form.dataset.row : null;
    var status = form.querySelector("[data-save-status]");
    var data = {};
    var missing = null;
    s.fields.forEach(function (f) {
      var el = form.elements[f.key];
      data[f.key] = f.type === "visible" ? !el.checked : el.value.trim();
      if (f.required && !data[f.key] && !missing) missing = f;
    });
    if (missing) {
      setStatus(status, "error", "Please fill in “" + missing.label + "”.");
      var el = form.elements[missing.key];
      if (el && el.focus) el.focus();
      return;
    }
    if (data["End date"] && data["End date"] < data.Date) {
      return setStatus(status, "error", "The end date is before the start date. Please check the dates.");
    }
    if (data["RSVP link"] && !/^https?:\/\//.test(data["RSVP link"])) data["RSVP link"] = "https://" + data["RSVP link"];

    var record = row ? find(section, row) : null;
    var done = busy(form.querySelector('[type="submit"]'), "Saving…");
    setStatus(status, "info", "Saving… please wait.");
    api("save", { tab: section, row: row || "", key: keyOf(section, record), data: JSON.stringify(data) })
      .then(function (res) {
        Object.assign(state.rows, res.rows);
        state.dirty = false;
        if (section === "gallery" && !row) {
          setFlash("success", "The album was created. Now add photos below.");
          go("#/gallery/" + res.row);
        } else {
          setFlash("success", "Saved. The website has been updated.");
          go("#/" + section);
        }
      })
      .catch(function (err) {
        done();
        handleError(err, status, section);
      });
  };

  var deleteItem = function (button) {
    var form = button.closest("form");
    var section = form.dataset.section;
    var record = find(section, +form.dataset.row);
    var name = keyOf(section, record);
    var extra = section === "gallery" ? " The photos will stay saved in Google Drive." : "";
    if (!window.confirm("Delete “" + name + "”? This cannot be undone." + extra)) return;
    var status = form.querySelector("[data-save-status]");
    var done = busy(button, "Deleting…");
    api("delete", { tab: section, row: record._row, key: name })
      .then(function (res) {
        Object.assign(state.rows, res.rows);
        state.dirty = false;
        setFlash("success", "“" + name + "” was deleted.");
        go("#/" + section);
      })
      .catch(function (err) {
        done();
        handleError(err, status, section);
      });
  };

  var moveItem = function (button) {
    var section = button.closest("[data-section]").dataset.section;
    var record = find(section, +button.dataset.row);
    app.querySelectorAll('[data-action="move"]').forEach(function (b) { b.disabled = true; });
    api("move", { tab: section, row: record._row, key: keyOf(section, record), direction: button.dataset.direction })
      .then(function (res) {
        Object.assign(state.rows, res.rows);
        renderList(section, true);
      })
      .catch(function (err) { handleError(err, null, section); });
  };

  var deletePhoto = function (button) {
    if (!window.confirm("Remove this photo from the album?")) return;
    var row = +button.closest("[data-album]").dataset.row;
    var status = app.querySelector("[data-album-status]");
    busy(button, "Removing…");
    api("delete_photo", { album_row: row, album_key: keyOf("gallery", find("gallery", row)), file_id: button.dataset.id })
      .then(function (res) {
        state.rows.gallery = res.rows.gallery;
        refreshPhotoGrid(row);
        setStatus(status, "success", "The photo was removed.");
      })
      .catch(function (err) { handleError(err, status, "gallery"); });
  };

  var updateApplication = function (card, data, button, message) {
    var row = +card.dataset.row;
    var record = find("applications", row);
    var status = card.querySelector("[data-save-status]");
    var done = button ? busy(button, "Saving…") : function () {};
    return api("save", { tab: "applications", row: row, key: keyOf("applications", record), data: JSON.stringify(data) })
      .then(function (res) {
        Object.assign(state.rows, res.rows);
        if (message) {
          setFlash("success", message);
          go("#/applications");
        } else {
          renderApplication(row, true);
          setStatus(app.querySelector("[data-save-status]"), "success", "Saved.");
        }
      })
      .catch(function (err) {
        done();
        handleError(err, status, "applications");
      });
  };

  var approveApplication = function (button) {
    var card = button.closest("[data-application]");
    var record = find("applications", +card.dataset.row);
    var status = card.querySelector("[data-save-status]");
    var done = busy(button, "Approving…");
    api("approve", { row: record._row, key: keyOf("applications", record) })
      .then(function (res) {
        Object.assign(state.rows, res.rows);
        setFlash("success", res.listed
          ? record.Name + " was approved and now appears in the members directory."
          : record.Name + " was approved. They asked not to be listed, so they are hidden from the public directory.");
        go("#/applications");
      })
      .catch(function (err) {
        done();
        handleError(err, status, "applications");
      });
  };

  var signOut = function () {
    api("sign_out").catch(function () { /* the session is forgotten locally either way */ });
    saveSession(null);
    state.rows = null;
    state.dirty = false;
    setFlash("success", "You are signed out.");
    if (location.hash) history.replaceState(null, "", location.pathname);
    render();
  };

  // ---- Events -----------------------------------------------------------

  app.addEventListener("submit", function (e) {
    var form = e.target;
    e.preventDefault();
    if (form.dataset.form === "email") submitEmail(form);
    else if (form.dataset.form === "code") submitCode(form);
    else if (form.dataset.form === "edit") submitEdit(form);
  });

  app.addEventListener("click", function (e) {
    var button = e.target.closest("[data-action]");
    if (!button || button.disabled) return;
    var action = button.dataset.action;
    if (action === "sign-out") signOut();
    else if (action === "reload") { state.rows = null; render(); loadAll(); }
    else if (action === "change-email") { state.codeEmail = ""; render(); }
    else if (action === "resend") {
      var status = app.querySelector(".admin-status");
      api("request_code", { email: state.codeEmail })
        .then(function () { setStatus(status, "success", "A new code is on its way. Please use the newest email."); })
        .catch(function (err) { setStatus(status, "error", err.message); });
    }
    else if (action === "remove-image") {
      var field = button.closest("[data-image-field]");
      field.querySelector('input[type="hidden"]').value = "";
      field.querySelector("[data-image-preview]").innerHTML = "<span>No photo</span>";
      field.querySelector("[data-image-label]").textContent = "Choose a photo";
      button.hidden = true;
      state.dirty = true;
    }
    else if (action === "delete") deleteItem(button);
    else if (action === "move") moveItem(button);
    else if (action === "delete-photo") deletePhoto(button);
    else if (action === "approve") approveApplication(button);
    else if (action === "decline") {
      if (window.confirm("Mark this application as declined?")) {
        updateApplication(button.closest("[data-application]"), { Status: "Declined" }, button, "The application was marked as declined.");
      }
    }
  });

  app.addEventListener("change", function (e) {
    var t = e.target;
    if (t.matches("[data-image-input]")) uploadImage(t);
    else if (t.matches("[data-album-input]")) uploadAlbumPhotos(t);
    else if (t.matches("[data-paid]")) updateApplication(t.closest("[data-application]"), { Paid: t.checked });
  });

  app.addEventListener("input", function (e) {
    var t = e.target;
    if (t.closest('[data-form="edit"]')) state.dirty = true;
    if (t.matches("[data-admin-search]")) {
      var q = t.value.trim().toLowerCase();
      app.querySelectorAll(".admin-item").forEach(function (item) {
        item.hidden = q && item.dataset.search.indexOf(q) === -1;
      });
    }
  });

  var currentHash = location.hash;
  window.addEventListener("hashchange", function () {
    if (state.dirty && !window.confirm("You have changes that are not saved. Leave without saving them?")) {
      history.replaceState(null, "", currentHash || location.pathname);
      return;
    }
    state.dirty = false;
    currentHash = location.hash;
    render();
  });

  window.addEventListener("beforeunload", function (e) {
    if (state.dirty) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  render();
  if (API && state.session) loadAll();
})();
