(function () {
  // Mobile navigation
  var toggle = document.querySelector(".nav-toggle");
  var nav = document.getElementById("site-nav");
  if (toggle && nav) {
    toggle.addEventListener("click", function () {
      var open = nav.classList.toggle("open");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }

  // Members directory search (the directory is rendered later by content.js)
  document.addEventListener("input", function (e) {
    if (!e.target.matches("[data-member-search]")) return;
    var q = e.target.value.trim().toLowerCase();
    var visible = 0;
    document.querySelectorAll("[data-member-grid] .person-card").forEach(function (card) {
      var match = !q || card.dataset.search.indexOf(q) !== -1;
      card.hidden = !match;
      if (match) visible++;
    });
    var count = document.querySelector("[data-member-count]");
    var emptyMsg = document.querySelector("[data-member-empty]");
    if (count) count.textContent = visible + (visible === 1 ? " member" : " members");
    if (emptyMsg) emptyMsg.hidden = visible !== 0;
  });

  // Gallery lightbox (photos are rendered later by content.js)
  var box = document.createElement("div");
  box.className = "lightbox";
  box.hidden = true;
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", "Photo viewer");
  box.innerHTML =
    '<button class="lightbox-close" aria-label="Close">&times;</button>' +
    '<button class="lightbox-nav prev" aria-label="Previous photo">&lsaquo;</button>' +
    '<figure><img alt=""><figcaption></figcaption></figure>' +
    '<button class="lightbox-nav next" aria-label="Next photo">&rsaquo;</button>';
  document.body.appendChild(box);
  var boxImg = box.querySelector("img");
  var boxCaption = box.querySelector("figcaption");
  var photos = [];
  var current = 0;
  var lastFocus = null;

  var show = function (i) {
    current = (i + photos.length) % photos.length;
    var link = photos[current];
    boxImg.src = link.getAttribute("href");
    boxImg.alt = link.dataset.caption || "";
    boxCaption.textContent = link.dataset.caption || "";
  };
  var close = function () {
    box.hidden = true;
    document.body.style.overflow = "";
    if (lastFocus) lastFocus.focus();
  };

  document.addEventListener("click", function (e) {
    var link = e.target.closest("[data-lightbox]");
    if (!link) return;
    e.preventDefault();
    photos = Array.prototype.slice.call(document.querySelectorAll("[data-lightbox]"));
    lastFocus = link;
    show(photos.indexOf(link));
    box.hidden = false;
    document.body.style.overflow = "hidden";
    box.querySelector(".lightbox-close").focus();
  });
  box.querySelector(".lightbox-close").addEventListener("click", close);
  box.querySelector(".prev").addEventListener("click", function () { show(current - 1); });
  box.querySelector(".next").addEventListener("click", function () { show(current + 1); });
  box.addEventListener("click", function (e) {
    if (e.target === box) close();
  });
  document.addEventListener("keydown", function (e) {
    if (box.hidden) return;
    if (e.key === "Escape") close();
    if (e.key === "ArrowLeft") show(current - 1);
    if (e.key === "ArrowRight") show(current + 1);
  });

  // Membership form → Applications tab of the Google Sheet
  var form = document.querySelector("[data-enroll-form]");
  if (form) {
    var status = form.querySelector("[data-form-status]");
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var button = form.querySelector("button[type=submit]");
      button.disabled = true;
      status.className = "form-status";
      status.textContent = "Sending…";
      fetch(form.action, {
        method: "POST",
        body: new URLSearchParams(new FormData(form)),
      })
        .then(function (res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
          return res.json();
        })
        .then(function (result) {
          if (!result.ok) throw new Error(result.error || "Rejected");
          form.reset();
          status.classList.add("success");
          status.textContent = "Thank you! Your application was received. A board member will be in touch soon.";
        })
        .catch(function () {
          status.classList.add("error");
          status.textContent = "Sorry, something went wrong. Please try again or email us directly.";
        })
        .finally(function () {
          button.disabled = false;
        });
    });
  }
})();
