// Renders News, Events, Gallery, Board and Members from the Google Sheets backend
// (google-apps-script/Code.gs). Any element with data-render="<name>" is filled in.
(function () {
  var targets = document.querySelectorAll("[data-render]");
  if (!targets.length) return;

  var meta = document.querySelector('meta[name="duaami-content-api"]');
  var API = meta ? meta.content : "";
  var STORAGE_KEY = "duaami-content";

  var esc = function (s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  };

  var parseDate = function (iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  };

  var fmt = function (iso, options) {
    var d = parseDate(iso);
    return d ? d.toLocaleDateString("en-US", options) : esc(iso);
  };
  var longDate = function (iso) { return fmt(iso, { month: "long", day: "numeric", year: "numeric" }); };
  var fullDate = function (iso) { return fmt(iso, { weekday: "long", month: "long", day: "numeric", year: "numeric" }); };

  var now = new Date();
  var today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
  var lastDay = function (e) { return e.endDate || e.date; };

  // Supports [link text](https://...), bare https:// links and **bold** in Sheet text.
  var linkify = function (html) {
    return html
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, function (match, label, href, bare) {
        var url = href || bare;
        return '<a href="' + url + '" target="_blank" rel="noopener">' + (label || url) + "</a>";
      })
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  };
  var formatBody = function (text) {
    return String(text || "")
      .split(/\n\s*\n/)
      .filter(function (p) { return p.trim(); })
      .map(function (p) { return "<p>" + linkify(esc(p.trim())).replace(/\n/g, "<br>") + "</p>"; })
      .join("");
  };

  var param = function (name) {
    return new URLSearchParams(window.location.search).get(name) || "";
  };

  var limitOf = function (el) {
    var n = parseInt(el.dataset.limit, 10);
    return n > 0 ? n : Infinity;
  };

  var hideSection = function (el, hide) {
    var section = el.closest("[data-hide-when-empty]");
    if (section) section.hidden = hide;
  };

  var empty = function (text) { return '<p class="empty">' + text + "</p>"; };

  var avatarIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0 2c-4.42 0-8 2.24-8 5v1h16v-1c0-2.76-3.58-5-8-5Z"/></svg>';

  // ---- Templates --------------------------------------------------------

  var eventCard = function (e) {
    var d = parseDate(e.date);
    var url = "/events/details/?id=" + encodeURIComponent(e.id);
    return (
      '<article class="card event-card">' +
        '<div class="event-date">' +
          '<span class="month">' + (d ? d.toLocaleDateString("en-US", { month: "short" }) : "") + "</span>" +
          '<span class="day">' + (d ? d.getDate() : "") + "</span>" +
          '<span class="year">' + (d ? d.getFullYear() : "") + "</span>" +
        "</div>" +
        '<div class="event-body">' +
          '<h3><a href="' + url + '">' + esc(e.title) + "</a></h3>" +
          '<p class="event-meta">' +
            (e.time ? "<span>" + esc(e.time) + "</span>" : "") +
            (e.location ? "<span>" + esc(e.location) + "</span>" : "") +
          "</p>" +
          (e.summary ? "<p>" + esc(e.summary) + "</p>" : "") +
          '<a class="text-link" href="' + url + '">Event details &rarr;</a>' +
        "</div>" +
      "</article>"
    );
  };

  var newsCard = function (n) {
    var url = "/news/article/?id=" + encodeURIComponent(n.id);
    var image = n.image
      ? '<img src="' + esc(n.image) + '" alt="" loading="lazy">'
      : '<img class="placeholder" src="/assets/images/logo-256.jpg" alt="" loading="lazy">';
    return (
      '<article class="card news-card">' +
        '<a class="news-image" href="' + url + '" tabindex="-1" aria-hidden="true">' + image + "</a>" +
        '<div class="news-body">' +
          '<p class="news-date">' + longDate(n.date) + "</p>" +
          '<h3><a href="' + url + '">' + esc(n.title) + "</a></h3>" +
          (n.summary ? "<p>" + esc(n.summary) + "</p>" : "") +
          '<a class="text-link" href="' + url + '">Read more &rarr;</a>' +
        "</div>" +
      "</article>"
    );
  };

  var personCard = function (p) {
    var place = p.department ? esc(p.department) + (p.session ? ", " + esc(p.session) : "") : p.session ? "Session " + esc(p.session) : "";
    var search = [p.name, p.role, p.department, p.session, p.hall, p.city, p.profession].join(" ").toLowerCase();
    return (
      '<article class="card person-card" data-search="' + esc(search) + '">' +
        '<div class="avatar">' + (p.photo ? '<img src="' + esc(p.photo) + '" alt="' + esc(p.name) + '" loading="lazy">' : avatarIcon) + "</div>" +
        "<h3>" + esc(p.name) + "</h3>" +
        (p.role ? '<p class="role">' + esc(p.role) + "</p>" : "") +
        '<ul class="person-details">' +
          (place ? "<li>" + place + "</li>" : "") +
          (p.hall ? "<li>" + esc(p.hall) + "</li>" : "") +
          (p.profession ? "<li>" + esc(p.profession) + "</li>" : "") +
          (p.city ? "<li>" + esc(p.city) + ", MI</li>" : "") +
        "</ul>" +
        (p.bio ? '<p class="bio">' + esc(p.bio) + "</p>" : "") +
      "</article>"
    );
  };

  var galleryItem = function (photo, album) {
    var caption = photo.caption || album;
    return (
      '<a class="gallery-item" href="' + esc(photo.src) + '" data-lightbox data-caption="' + esc(caption) + '">' +
        '<img src="' + esc(photo.thumb || photo.src) + '" alt="' + esc(caption) + '" loading="lazy">' +
        (photo.caption ? '<span class="gallery-caption">' + esc(photo.caption) + "</span>" : "") +
      "</a>"
    );
  };

  var pageHeader = function (eyebrow, title, lead) {
    return (
      '<section class="page-header"><div class="container">' +
        '<p class="eyebrow">' + eyebrow + "</p>" +
        "<h1>" + esc(title) + "</h1>" +
        (lead ? '<p class="lead">' + lead + "</p>" : "") +
      "</div></section>"
    );
  };

  // ---- Renderers --------------------------------------------------------

  var renderers = {
    "events-upcoming": function (c, el) {
      var list = c.events.filter(function (e) { return lastDay(e) >= today; }).slice(0, limitOf(el));
      return list.length
        ? '<div class="event-list">' + list.map(eventCard).join("") + "</div>"
        : empty("Nothing scheduled yet — new events will be posted here.");
    },

    "events-past": function (c, el) {
      var list = c.events.filter(function (e) { return lastDay(e) < today; }).reverse();
      hideSection(el, !list.length);
      return '<div class="event-list past">' + list.map(eventCard).join("") + "</div>";
    },

    news: function (c, el) {
      var list = c.news.slice(0, limitOf(el));
      return list.length ? '<div class="news-grid">' + list.map(newsCard).join("") + "</div>" : empty("No news yet.");
    },

    "gallery-preview": function (c, el) {
      var items = [];
      c.gallery.forEach(function (album) {
        album.photos.forEach(function (photo) { items.push(galleryItem(photo, album.title)); });
      });
      items = items.slice(0, limitOf(el));
      hideSection(el, !items.length);
      return '<div class="gallery-grid">' + items.join("") + "</div>";
    },

    gallery: function (c) {
      if (!c.gallery.length) {
        return '<div class="empty-state"><h2>Photos coming soon.</h2><p>Pictures from our events will be shared here.</p></div>';
      }
      return c.gallery.map(function (album) {
        return (
          '<section class="album"><div class="album-head">' +
            "<h2>" + esc(album.title) + "</h2>" +
            (album.date ? '<p class="album-date">' + longDate(album.date) + "</p>" : "") +
            (album.description ? '<p class="muted">' + esc(album.description) + "</p>" : "") +
          '</div><div class="gallery-grid">' +
            album.photos.map(function (photo) { return galleryItem(photo, album.title); }).join("") +
          "</div></section>"
        );
      }).join("");
    },

    board: function (c) {
      return c.board.length
        ? '<div class="people-grid">' + c.board.map(personCard).join("") + "</div>"
        : empty("Board members will be announced soon.");
    },

    members: function (c) {
      var list = c.members;
      if (!list.length) {
        return (
          '<div class="empty-state"><h2>Our directory is just getting started.</h2>' +
          "<p>Members who opt in to the directory will be listed here.</p>" +
          '<a class="btn btn-gold" href="/membership/">Become a Member</a></div>'
        );
      }
      return (
        '<div class="directory-tools">' +
          '<label class="visually-hidden" for="member-search">Search members</label>' +
          '<input id="member-search" type="search" placeholder="Search by name, department, session, hall or city" data-member-search>' +
          '<span class="muted" data-member-count>' + list.length + (list.length === 1 ? " member" : " members") + "</span>" +
        "</div>" +
        '<div class="people-grid" data-member-grid>' + list.map(personCard).join("") + "</div>" +
        '<p class="empty" hidden data-member-empty>No members match your search.</p>'
      );
    },

    "news-article": function (c) {
      var id = param("id");
      var n = c.news.filter(function (x) { return x.id === id; })[0];
      if (!n) {
        return pageHeader("News", "Article not found") +
          '<section class="section"><div class="container narrow"><p>This article may have been moved or removed.</p>' +
          '<p><a href="/news/">&larr; All news</a></p></div></section>';
      }
      document.title = n.title + " | " + document.title.split(" | ").pop();
      return (
        pageHeader("News", n.title, longDate(n.date)) +
        '<section class="section"><article class="container narrow prose">' +
          (n.image ? '<img class="cover" src="' + esc(n.image) + '" alt="">' : "") +
          formatBody(n.body || n.summary) +
          '<p class="back-link"><a href="/news/">&larr; All news</a></p>' +
        "</article></section>"
      );
    },

    "event-detail": function (c) {
      var id = param("id");
      var e = c.events.filter(function (x) { return x.id === id; })[0];
      if (!e) {
        return pageHeader("Event", "Event not found") +
          '<section class="section"><div class="container narrow"><p>This event may have been moved or removed.</p>' +
          '<p><a href="/events/">&larr; All events</a></p></div></section>';
      }
      document.title = e.title + " | " + document.title.split(" | ").pop();
      return (
        pageHeader("Event", e.title, esc(e.summary)) +
        '<section class="section"><div class="container narrow">' +
          '<div class="event-meta-box">' +
            '<div><span class="label">Date</span><strong>' + fullDate(e.date) + (e.endDate ? " – " + fullDate(e.endDate) : "") + "</strong></div>" +
            (e.time ? '<div><span class="label">Time</span><strong>' + esc(e.time) + "</strong></div>" : "") +
            (e.location ? '<div><span class="label">Location</span><strong>' + esc(e.location) + "</strong></div>" : "") +
            (e.rsvp ? '<a class="btn btn-gold" href="' + esc(e.rsvp) + '" target="_blank" rel="noopener">RSVP</a>' : "") +
          "</div>" +
          '<article class="prose">' +
            (e.image ? '<img class="cover" src="' + esc(e.image) + '" alt="">' : "") +
            formatBody(e.body) +
            '<p class="back-link"><a href="/events/">&larr; All events</a></p>' +
          "</article>" +
        "</div></section>"
      );
    },
  };

  // ---- Loading ----------------------------------------------------------

  var renderAll = function (content) {
    ["news", "events", "gallery", "board", "members"].forEach(function (key) {
      if (!Array.isArray(content[key])) content[key] = [];
    });
    targets.forEach(function (el) {
      var render = renderers[el.dataset.render];
      if (render) el.innerHTML = render(content, el);
      el.removeAttribute("aria-busy");
    });
  };

  var showError = function () {
    targets.forEach(function (el) {
      el.innerHTML = empty("Sorry, this content couldn't be loaded right now. Please refresh the page to try again.");
      el.removeAttribute("aria-busy");
    });
  };

  var cached = null;
  try { cached = localStorage.getItem(STORAGE_KEY); } catch (err) { /* storage unavailable */ }
  if (cached) {
    try { renderAll(JSON.parse(cached)); } catch (err) { cached = null; }
  }

  if (!API) {
    if (!cached) showError();
    return;
  }

  fetch(API)
    .then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.text();
    })
    .then(function (text) {
      var content = JSON.parse(text);
      if (text === cached) return;
      try { localStorage.setItem(STORAGE_KEY, text); } catch (err) { /* storage full or unavailable */ }
      renderAll(content);
    })
    .catch(function () {
      if (!cached) showError();
    });
})();
