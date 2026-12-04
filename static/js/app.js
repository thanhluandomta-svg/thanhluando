(() => {
  "use strict";

  const STORAGE_FAVS = "docvault_favorites_v1";
  const STORAGE_DONE = "docvault_done_v1";
  const STORAGE_LOCAL_VIEWS = "docvault_local_views_v1";
  const ABACUS_API_BASE = "https://abacus.jasoncameron.dev";
  const STATIC_PAYLOAD =
    typeof window !== "undefined" && window.__DOCVAULT_STATIC__
      ? window.__DOCVAULT_STATIC__
      : null;
  const IS_STATIC = Boolean(STATIC_PAYLOAD);

  const KIND_ICONS = {
    pdf: "📄",
    word: "📝",
    excel: "📊",
    slide: "📽️",
    image: "🖼️",
    video: "🎬",
    audio: "🎵",
    text: "💻",
    archive: "📦",
    other: "📎",
  };

  const KIND_LABELS = {
    pdf: "PDF",
    word: "Word",
    excel: "Excel",
    slide: "Slide",
    image: "Ảnh",
    video: "Video",
    audio: "Audio",
    text: "Text/Code",
    archive: "ZIP/Nén",
    other: "Tệp",
  };

  const state = {
    isAdmin: false,
    settings: {},
    stats: {},
    categories: [],
    documents: [],
    staticDocuments: [],
    activity: [],
    nav: "home",
    activeCategoryId: null,
    parentViewMode: "folders",
    collapsedParents: new Set(),
    searchQuery: "",
    kindFilter: "all",
    sortBy: "newest",
    viewMode: "grid",
    favorites: loadIdSet(STORAGE_FAVS),
    doneDocs: loadIdSet(STORAGE_DONE),
    queuedFiles: [],
    editingDoc: null,
    previewDoc: null,
    previewTarget: null,
    pendingAdminAction: null,
    confirmCallback: null,
    countdownTimer: null,
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function loadIdSet(key) {
    try {
      const raw = JSON.parse(localStorage.getItem(key) || "[]");
      return new Set(Array.isArray(raw) ? raw.map(Number) : []);
    } catch {
      return new Set();
    }
  }

  function saveIdSet(key, setObj) {
    localStorage.setItem(key, JSON.stringify(Array.from(setObj)));
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString("vi-VN", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  }

  function formatRelativeTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
    if (diffSec < 60) return "Vừa xong";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} phút trước`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} giờ trước`;
    return formatDate(iso);
  }

  function showToast(message, isError = false) {
    const container = $("#toastContainer");
    const toast = document.createElement("div");
    toast.className = `toast${isError ? " error" : ""}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 3400);
  }

  async function apiFetch(url, options = {}) {
    const opts = { ...options };
    if (opts.body && !(opts.body instanceof FormData) && typeof opts.body === "object") {
      opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, opts);
    const isJson = (res.headers.get("content-type") || "").includes("application/json");
    const payload = isJson ? await res.json() : null;
    if (!res.ok) {
      const errMsg = (payload && payload.error) || `Lỗi máy chủ (${res.status})`;
      throw new Error(errMsg);
    }
    return payload;
  }

  function parseExternalEmbed(rawUrl) {
    try {
      const u = new URL(rawUrl);
      let ytId = null;
      if (u.hostname.includes("youtu.be")) {
        ytId = u.pathname.replace(/^\/+/, "").split("/")[0] || null;
      } else if (u.hostname.includes("youtube.com") || u.hostname.includes("youtube-nocookie.com")) {
        if (u.searchParams.get("v")) {
          ytId = u.searchParams.get("v");
        } else {
          const parts = u.pathname.split("/").filter(Boolean);
          if ((parts[0] === "shorts" || parts[0] === "embed" || parts[0] === "live") && parts[1]) {
            ytId = parts[1];
          }
        }
      }
      if (ytId && /^[A-Za-z0-9_-]{6,20}$/.test(ytId)) {
        return {
          provider: "youtube",
          videoId: ytId,
          embedUrl: `https://www.youtube-nocookie.com/embed/${ytId}?autoplay=1&rel=0&playsinline=1&iv_load_policy=3`,
        };
      }
      if (u.hostname.includes("vimeo.com")) {
        const id = u.pathname.split("/").filter(Boolean)[0];
        if (id && /^\d+$/.test(id)) {
          return { provider: "vimeo", embedUrl: `https://player.vimeo.com/video/${id}` };
        }
      }
      if (u.hostname === "drive.google.com") {
        const fileMatch = u.pathname.match(/\/file\/d\/([^/]+)/);
        if (fileMatch && fileMatch[1]) {
          return { provider: "drive", embedUrl: `https://drive.google.com/file/d/${fileMatch[1]}/preview` };
        }
        const openId = u.searchParams.get("id");
        if (openId && (u.pathname === "/open" || u.pathname === "/uc")) {
          return { provider: "drive", embedUrl: `https://drive.google.com/file/d/${openId}/preview` };
        }
      }
      if (u.hostname === "docs.google.com") {
        const docMatch = u.pathname.match(/\/(document|spreadsheets|presentation)\/d\/([^/]+)/);
        if (docMatch && docMatch[1] && docMatch[2]) {
          return {
            provider: "drive",
            embedUrl: `https://docs.google.com/${docMatch[1]}/d/${docMatch[2]}/preview`,
          };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  function toEmbedUrl(rawUrl) {
    const parsed = parseExternalEmbed(rawUrl);
    return parsed ? parsed.embedUrl : null;
  }

  function loadLocalViewsMap() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_LOCAL_VIEWS) || "{}");
      return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    } catch {
      return {};
    }
  }

  function saveLocalViewsMap(map) {
    try {
      localStorage.setItem(STORAGE_LOCAL_VIEWS, JSON.stringify(map));
    } catch {
      // Ignore storage quota errors
    }
  }

  function getStaticCounterNamespace() {
    const host = String(window.location.hostname || "hvktqs-mta")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const firstSeg = String(window.location.pathname || "")
      .split("/")
      .filter(Boolean)[0] || "docs";
    const seg = firstSeg
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    return `hvktqs-${host}-${seg}`.slice(0, 60) || "hvktqs-mta-docs";
  }

  function canUseRemoteCounter() {
    return (
      IS_STATIC &&
      typeof fetch === "function" &&
      (window.location.protocol === "https:" || window.location.protocol === "http:")
    );
  }

  async function fetchAbacusCount(docId, action) {
    if (!canUseRemoteCounter()) return null;
    const ns = getStaticCounterNamespace();
    const url = `${ABACUS_API_BASE}/${action}/${encodeURIComponent(ns)}/doc-${encodeURIComponent(String(docId))}`;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 4500) : null;
    try {
      const res = await fetch(url, {
        method: "GET",
        mode: "cors",
        cache: "no-store",
        signal: controller ? controller.signal : undefined,
      });
      if (action === "get" && res.status === 404) return 0;
      if (!res.ok) return null;
      const data = await res.json();
      const val = Number(data && data.value);
      return Number.isFinite(val) && val >= 0 ? val : null;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function syncDocViewsInDOM(docId, count) {
    const safeCount = Math.max(0, Number(count || 0));
    const docInList = state.documents.find((d) => d.id === docId);
    if (docInList) docInList.views_count = safeCount;
    const docInStatic = state.staticDocuments.find((d) => d.id === docId);
    if (docInStatic) docInStatic.views_count = safeCount;

    $$(`[data-views-doc-id="${docId}"] .card-views-num`).forEach((el) => {
      el.textContent = String(safeCount);
    });

    if (state.previewDoc && state.previewDoc.id === docId) {
      state.previewDoc.views_count = safeCount;
      const pvStats = $("#pvStats");
      if (pvStats) {
        pvStats.textContent = `👁️ ${safeCount} lượt xem · ⬇ ${state.previewDoc.downloads_count} lượt tải · Cập nhật ${formatDate(state.previewDoc.updated_at)}`;
      }
    }
  }

  async function hydrateStaticViewCounts(docs) {
    if (!canUseRemoteCounter() || !Array.isArray(docs) || !docs.length) return;
    const localViews = loadLocalViewsMap();
    const queue = [...docs];
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length) {
        const doc = queue.shift();
        if (!doc) break;
        const remoteVal = await fetchAbacusCount(doc.id, "get");
        if (remoteVal === null) continue;
        const baseViews = Math.max(0, Number(doc._base_views_count ?? doc.views_count ?? 0));
        const localBump = Math.max(0, Number(localViews[doc.id] || 0));
        const merged = Math.max(baseViews + remoteVal, baseViews + localBump, Number(doc.views_count || 0));
        if (merged !== Number(doc.views_count || 0)) {
          syncDocViewsInDOM(doc.id, merged);
        }
      }
    });
    await Promise.all(workers);
  }

  // ---- DATA LOADING ----
  async function bootstrap() {
    try {
      if (IS_STATIC) {
        document.body.classList.add("is-static-mode");
        state.isAdmin = false;
        state.settings = STATIC_PAYLOAD.settings || {};
        state.categories = Array.isArray(STATIC_PAYLOAD.categories) ? STATIC_PAYLOAD.categories : [];
        state.stats = STATIC_PAYLOAD.stats || {};
        state.activity = Array.isArray(STATIC_PAYLOAD.activity) ? STATIC_PAYLOAD.activity : [];
        const localViews = loadLocalViewsMap();
        state.staticDocuments = (Array.isArray(STATIC_PAYLOAD.documents) ? STATIC_PAYLOAD.documents : []).map((d) => {
          const baseViews = Math.max(0, Number(d.views_count || 0));
          const localBump = Math.max(0, Number(localViews[d.id] || 0));
          return {
            ...d,
            _base_views_count: baseViews,
            views_count: baseViews + localBump,
          };
        });
        applySettingsToUI();
        renderSidebarCategories();
        populateCategorySelect();
        renderStats();
        renderActivity();
        await refreshDocuments();
        renderAll();
        hydrateStaticViewCounts(state.staticDocuments);
        return;
      }
      await Promise.all([refreshAuth(), refreshSettings(), refreshCategories(), refreshStats(), refreshActivity()]);
      await refreshDocuments();
      renderAll();
    } catch (err) {
      showToast(err.message || "Không thể tải dữ liệu từ máy chủ.", true);
    }
  }

  async function refreshAuth() {
    if (IS_STATIC) {
      state.isAdmin = false;
      document.body.classList.remove("is-admin");
      return;
    }
    const data = await apiFetch("/api/auth/me");
    state.isAdmin = Boolean(data.is_admin);
    document.body.classList.toggle("is-admin", state.isAdmin);
    updateAdminUI();
  }

  async function refreshSettings() {
    if (IS_STATIC) return;
    state.settings = await apiFetch("/api/settings");
    applySettingsToUI();
  }

  async function refreshStats() {
    if (IS_STATIC) return;
    state.stats = await apiFetch("/api/stats");
    renderStats();
  }

  async function refreshCategories() {
    if (IS_STATIC) return;
    state.categories = await apiFetch("/api/categories");
    renderSidebarCategories();
    populateCategorySelect();
  }

  async function refreshDocuments() {
    if (IS_STATIC) {
      const list = [...state.staticDocuments];
      const byNewest = (a, b) =>
        String(b.updated_at || "").localeCompare(String(a.updated_at || "")) || (b.id - a.id);
      if (state.sortBy === "recent") {
        list.sort(byNewest);
      } else if (state.sortBy === "downloads") {
        list.sort((a, b) => (b.downloads_count || 0) - (a.downloads_count || 0) || byNewest(a, b));
      } else if (state.sortBy === "title") {
        list.sort((a, b) => String(a.title || "").localeCompare(String(b.title || ""), "vi", { sensitivity: "base" }));
      } else {
        list.sort((a, b) => (Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned))) || byNewest(a, b));
      }
      state.documents = list;
      updateNavCounts();
      return;
    }
    const params = new URLSearchParams();
    if (state.sortBy) params.set("sort", state.sortBy);
    state.documents = await apiFetch(`/api/documents?${params.toString()}`);
    updateNavCounts();
  }

  async function refreshActivity() {
    if (IS_STATIC) return;
    state.activity = await apiFetch("/api/activity");
    renderActivity();
  }

  async function reloadWorkspace() {
    await Promise.all([refreshCategories(), refreshDocuments(), refreshStats(), refreshActivity()]);
    renderAll();
  }

  // ---- UI RENDERING ----
  function updateAdminUI() {
    $("#topAdminLabel").textContent = state.isAdmin ? "Admin · Bật" : "Khách";
    $("#sidebarAdminIcon").textContent = state.isAdmin ? "🛡️" : "🔒";
    $("#sidebarAdminLabel").textContent = state.isAdmin ? "Đang bật Admin (Thoát)" : "Bật chế độ Admin";
    $("#heroUploadBtn").textContent = state.isAdmin ? "＋ Upload tài liệu mới" : "🔓 Bật Admin để Upload";
  }

  const BRANDING_DEFAULTS = {
    logo_size: 44,
    logo_zoom: 100,
    logo_pos_x: 50,
    logo_pos_y: 22,
    hero_min_height: 240,
    cover_fit: "cover",
    cover_zoom: 100,
    cover_pos_x: 50,
    cover_pos_y: 46,
    hero_overlay_opacity: 0.68,
  };

  function applyBrandingVisuals(cfg) {
    const logoSize = Number(cfg.logo_size ?? BRANDING_DEFAULTS.logo_size);
    const logoZoom = Number(cfg.logo_zoom ?? BRANDING_DEFAULTS.logo_zoom);
    const logoPosX = Number(cfg.logo_pos_x ?? BRANDING_DEFAULTS.logo_pos_x);
    const logoPosY = Number(cfg.logo_pos_y ?? BRANDING_DEFAULTS.logo_pos_y);

    const heroHeight = Number(cfg.hero_min_height ?? BRANDING_DEFAULTS.hero_min_height);
    const coverFit = cfg.cover_fit === "contain" ? "contain" : "cover";
    const coverZoom = Number(cfg.cover_zoom ?? BRANDING_DEFAULTS.cover_zoom);
    const coverPosX = Number(cfg.cover_pos_x ?? BRANDING_DEFAULTS.cover_pos_x);
    const coverPosY = Number(cfg.cover_pos_y ?? BRANDING_DEFAULTS.cover_pos_y);
    const overlay = Math.max(0, Math.min(0.95, Number(cfg.hero_overlay_opacity ?? BRANDING_DEFAULTS.hero_overlay_opacity)));

    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--logo-size", `${logoSize}px`);
    rootStyle.setProperty("--logo-zoom", String(logoZoom / 100));
    rootStyle.setProperty("--logo-pos-x", `${logoPosX}%`);
    rootStyle.setProperty("--logo-pos-y", `${logoPosY}%`);

    rootStyle.setProperty("--hero-min-height", `${heroHeight}px`);
    rootStyle.setProperty("--hero-bg-size", coverFit);
    rootStyle.setProperty("--cover-zoom", String(coverZoom / 100));
    rootStyle.setProperty("--cover-pos-x", `${coverPosX}%`);
    rootStyle.setProperty("--cover-pos-y", `${coverPosY}%`);
    rootStyle.setProperty("--hero-overlay", String(overlay));

    $("#logoSizeRange").value = String(logoSize);
    $("#logoSizeVal").textContent = `${logoSize}px`;
    $("#logoZoomRange").value = String(logoZoom);
    $("#logoZoomVal").textContent = `${logoZoom}%`;
    $("#logoPosXRange").value = String(logoPosX);
    $("#logoPosXVal").textContent = `${logoPosX}%`;
    $("#logoPosYRange").value = String(logoPosY);
    $("#logoPosYVal").textContent = `${logoPosY}%`;
    $("#logoPreviewDims").textContent = `${logoSize}px · ${logoZoom}%`;

    $("#coverFitSelect").value = coverFit;
    $("#heroHeightRange").value = String(heroHeight);
    $("#heroHeightVal").textContent = `${heroHeight}px`;
    $("#coverZoomRange").value = String(coverZoom);
    $("#coverZoomVal").textContent = `${coverZoom}%`;
    $("#coverPosXRange").value = String(coverPosX);
    $("#coverPosXVal").textContent = `${coverPosX}%`;
    $("#coverPosYRange").value = String(coverPosY);
    $("#coverPosYVal").textContent = `${coverPosY}%`;
    $("#coverOverlayRange").value = String(Math.round(overlay * 100));
    $("#coverOverlayVal").textContent = `${Math.round(overlay * 100)}%`;
    $("#coverPreviewDims").textContent = `${heroHeight}px · ${coverZoom}%`;
  }

  function readBrandingInputs() {
    return {
      logo_size: Number($("#logoSizeRange").value),
      logo_zoom: Number($("#logoZoomRange").value),
      logo_pos_x: Number($("#logoPosXRange").value),
      logo_pos_y: Number($("#logoPosYRange").value),
      hero_min_height: Number($("#heroHeightRange").value),
      cover_fit: $("#coverFitSelect").value,
      cover_zoom: Number($("#coverZoomRange").value),
      cover_pos_x: Number($("#coverPosXRange").value),
      cover_pos_y: Number($("#coverPosYRange").value),
      hero_overlay_opacity: (Number($("#coverOverlayRange").value) / 100).toFixed(2),
    };
  }

  function applySettingsToUI() {
    const s = state.settings;
    const siteName = s.site_name || "HVKTQS.MTA";
    document.title = `${siteName} — ${s.site_subtitle || "Kho tài liệu"}`;
    $("#brandName").textContent = siteName;
    $("#brandSubtitle").textContent = s.site_subtitle || "";
    $("#heroEyebrow").textContent = s.hero_eyebrow || "";
    $("#heroTitle").textContent = s.hero_title || "";
    $("#heroDesc").textContent = s.hero_desc || "";

    const logoUrl = s.logo_url || (IS_STATIC ? "./static/img/logo.jpg" : "/api/branding/logo");
    const coverUrl = s.cover_url || (IS_STATIC ? "./static/img/cover.jpg" : "/api/branding/cover");
    let resolvedCoverUrl = coverUrl;
    try {
      resolvedCoverUrl = new URL(coverUrl, window.location.href).href;
    } catch {
      // Fallback to original coverUrl if URL construction fails
    }
    $("#brandLogoImg").src = logoUrl;
    $("#faviconLink").href = logoUrl;
    $("#brandingLogoPreview").src = logoUrl;
    document.documentElement.style.setProperty("--hero-cover-url", `url("${resolvedCoverUrl}")`);
    applyBrandingVisuals(s);

    const tickerText = escapeHtml(s.ticker_text || "");
    $("#tickerInner").innerHTML = `<span><b>${tickerText}</b></span><span><b>${tickerText}</b></span>`;
    if (s.max_upload_mb) {
      $("#dropzoneLimitNote").textContent =
        `Hỗ trợ PDF, Word, Excel, Slide, Ảnh, Video, Audio, Code, ZIP... (tối đa ${s.max_upload_mb} MB/lần)`;
    }
    renderCountdown();
    renderFooter();
  }

  function renderCountdown() {
    const s = state.settings || {};
    $("#cdTitle").textContent = s.countdown_title || "Đếm ngược kỳ thi THPT Quốc gia 2027";
    $("#cdSubtitle").textContent =
      s.countdown_subtitle || "Lịch thi dự kiến ngày 11–12/06/2027 theo khung kế hoạch năm học của Bộ GD&ĐT.";
    $("#cdNote").textContent =
      s.countdown_note || "11/06/2027 • 07:30 GMT+7 · Môn Toán: 14:20 — 11/06/2027";

    const rawTarget = s.countdown_target || "2027-06-11T07:30:00+07:00";
    const targetMs = Date.parse(rawTarget);

    const tick = () => {
      if (Number.isNaN(targetMs)) {
        $("#cdDays").textContent = "--";
        $("#cdHours").textContent = "--";
        $("#cdMinutes").textContent = "--";
        $("#cdSeconds").textContent = "--";
        return;
      }
      const diff = Math.max(0, targetMs - Date.now());
      const totalSec = Math.floor(diff / 1000);
      const days = Math.floor(totalSec / 86400);
      const hours = Math.floor((totalSec % 86400) / 3600);
      const mins = Math.floor((totalSec % 3600) / 60);
      const secs = totalSec % 60;
      $("#cdDays").textContent = String(days);
      $("#cdHours").textContent = String(hours).padStart(2, "0");
      $("#cdMinutes").textContent = String(mins).padStart(2, "0");
      $("#cdSeconds").textContent = String(secs).padStart(2, "0");
    };

    if (state.countdownTimer) clearInterval(state.countdownTimer);
    tick();
    state.countdownTimer = setInterval(tick, 1000);
  }

  function safeExternalHref(rawUrl) {
    const clean = String(rawUrl || "").trim();
    return /^https?:\/\//i.test(clean) ? clean : "";
  }

  function renderFooter() {
    const footer = $("#siteFooter");
    const s = state.settings || {};
    const author = s.contact_author || s.site_name || "HVKTQS.MTA";
    const phone = String(s.contact_phone || "").trim();
    const email = String(s.contact_email || "").trim();
    const logoUrl = s.logo_url || (IS_STATIC ? "./static/img/logo.jpg" : "/api/branding/logo");

    const contactChips = [];
    if (phone) {
      const telDigits = phone.replace(/[^\d+]/g, "");
      contactChips.push(
        `<a class="contact-chip mono" href="tel:${escapeHtml(telDigits)}" title="Gọi điện">📞 ${escapeHtml(phone)}</a>`
      );
    }
    if (email) {
      contactChips.push(
        `<a class="contact-chip mono" href="mailto:${escapeHtml(email)}" title="Gửi email">✉️ ${escapeHtml(email)}</a>`
      );
    }

    const socialDefs = [
      {
        key: "contact_facebook",
        label: "Facebook",
        svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M22 12.07C22 6.5 17.52 2 12 2S2 6.5 2 12.07c0 5.02 3.66 9.18 8.44 9.93v-7.03H7.9v-2.9h2.54V9.85c0-2.52 1.49-3.92 3.78-3.92 1.09 0 2.24.2 2.24.2v2.47h-1.26c-1.24 0-1.63.78-1.63 1.57v1.9h2.78l-.44 2.9h-2.34V22c4.78-.75 8.43-4.91 8.43-9.93Z"/></svg>`,
      },
      {
        key: "contact_github",
        label: "GitHub",
        svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.54 2.87 8.39 6.84 9.75.5.1.68-.22.68-.49 0-.24-.01-1.05-.01-1.9-2.78.62-3.37-1.21-3.37-1.21-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.05 1.53 1.05.9 1.57 2.36 1.12 2.94.85.09-.66.35-1.12.63-1.37-2.22-.26-4.56-1.14-4.56-5.06 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.27 2.75 1.05a9.3 9.3 0 0 1 5 0c1.91-1.32 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.93-2.34 4.8-4.57 5.05.36.32.68.94.68 1.9 0 1.37-.01 2.47-.01 2.81 0 .27.18.6.69.49A10.27 10.27 0 0 0 22 12.26C22 6.58 17.52 2 12 2Z"/></svg>`,
      },
      {
        key: "contact_instagram",
        label: "Instagram",
        svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7.75 2h8.5A5.76 5.76 0 0 1 22 7.75v8.5A5.76 5.76 0 0 1 16.25 22h-8.5A5.76 5.76 0 0 1 2 16.25v-8.5A5.76 5.76 0 0 1 7.75 2Zm0 1.8A3.95 3.95 0 0 0 3.8 7.75v8.5a3.95 3.95 0 0 0 3.95 3.95h8.5a3.95 3.95 0 0 0 3.95-3.95v-8.5a3.95 3.95 0 0 0-3.95-3.95h-8.5Zm9.65 1.45a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5ZM12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10Zm0 1.8A3.2 3.2 0 1 0 15.2 12 3.2 3.2 0 0 0 12 8.8Z"/></svg>`,
      },
      {
        key: "contact_tiktok",
        label: "TikTok",
        svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64c.29 0 .58.04.86.13V9.4a6.34 6.34 0 0 0-1-.08A6.33 6.33 0 0 0 5 20.1a6.34 6.34 0 0 0 10.86-4.43V8.76a8.18 8.18 0 0 0 4.77 1.52V6.84c-.34 0-.69-.05-1.04-.15Z"/></svg>`,
      },
    ];

    const socialsHtml = socialDefs
      .map((item) => {
        const url = safeExternalHref(s[item.key]);
        if (!url) return "";
        return `
          <a class="social-btn" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">
            ${item.svg}
            <span>${item.label}</span>
          </a>
        `;
      })
      .filter(Boolean)
      .join("");

    if (!contactChips.length && !socialsHtml) {
      footer.hidden = true;
      return;
    }

    footer.hidden = false;
    footer.innerHTML = `
      <div class="footer-inner">
        <div class="footer-owner">
          <div class="footer-title">
            <img src="${escapeHtml(logoUrl)}" alt="Avatar">
            <span>${escapeHtml(author)}</span>
          </div>
          <div class="footer-contacts">${contactChips.join("")}</div>
        </div>
        <div class="social-links">${socialsHtml}</div>
      </div>
    `;
  }

  function renderStats() {
    const sizeEl = $("#sidebarStorageSize");
    const metaEl = $("#sidebarStorageMeta");
    if (!sizeEl && !metaEl) return;
    const st = state.stats || {};
    if (sizeEl) sizeEl.textContent = formatBytes(st.total_bytes || 0);
    if (metaEl) {
      metaEl.textContent =
        `${st.total_docs ?? 0} bài · ${st.total_files ?? 0} tệp · ${st.total_downloads ?? 0} lượt tải`;
    }
  }

  function updateNavCounts() {
    const navAllEl = $("#navAllCount");
    if (navAllEl) navAllEl.textContent = state.documents.length;
    const validIds = new Set(state.documents.map((d) => d.id));
    let favCount = 0;
    state.favorites.forEach((id) => {
      if (validIds.has(id)) favCount += 1;
    });
    $("#navFavCount").textContent = favCount;
  }

  function getRootCategories() {
    return state.categories.filter((c) => !c.parent_id);
  }

  function getChildCategories(parentId) {
    return state.categories.filter((c) => c.parent_id === parentId);
  }

  function renderSidebarCategories() {
    const host = $("#sidebarCategories");
    const roots = getRootCategories();
    const activeCat = state.categories.find((c) => c.id === state.activeCategoryId);
    const activeRootId = activeCat ? (activeCat.parent_id || activeCat.id) : null;

    host.innerHTML = roots
      .map((cat) => {
        const active = state.nav === "category" && state.activeCategoryId === cat.id ? " active" : "";
        const children = getChildCategories(cat.id);
        const isCollapsed =
          children.length > 0 &&
          state.collapsedParents.has(cat.id) &&
          activeRootId !== cat.id;

        const collapseBtn =
          children.length > 0
            ? `<button type="button" class="nav-collapse-btn" data-toggle-parent="${cat.id}" title="${isCollapsed ? "Mở nhánh" : "Thu gọn nhánh"}">${isCollapsed ? "▸" : "▾"}</button>`
            : "";

        const childrenHtml = isCollapsed
          ? ""
          : children
              .map((sub) => {
                const subActive =
                  state.nav === "category" && state.activeCategoryId === sub.id ? " active" : "";
                return `
                  <div class="nav-item is-child${subActive}" data-nav="category" data-cat-id="${sub.id}">
                    <span class="ic">${escapeHtml(sub.icon)}</span>
                    <span class="nav-text">${escapeHtml(sub.name)}</span>
                    <span class="nav-badge mono">${sub.direct_doc_count ?? sub.doc_count}</span>
                  </div>
                `;
              })
              .join("");

        return `
          <div class="nav-branch-wrap">
            <div class="nav-item${active}" data-nav="category" data-cat-id="${cat.id}">
              ${collapseBtn}
              <span class="ic">${escapeHtml(cat.icon)}</span>
              <span class="nav-text">${escapeHtml(cat.name)}</span>
              <button type="button" class="nav-add-branch admin-only" data-add-branch-parent="${cat.id}" title="Tạo thư mục nhánh trong ${escapeHtml(cat.name)}">＋</button>
              <span class="nav-badge mono">${cat.doc_count}</span>
            </div>
            ${childrenHtml}
          </div>
        `;
      })
      .join("");
  }

  function renderActivity() {
    $("#activityCount").textContent = state.activity.length;
    const list = $("#activityList");
    if (!state.activity.length) {
      list.innerHTML = `<div class="activity-item">Chưa có hoạt động nào.</div>`;
      return;
    }
    list.innerHTML = state.activity
      .map(
        (item) => `
          <div class="activity-item">
            <div>${escapeHtml(item.detail)}</div>
            <div class="activity-time mono">${escapeHtml(formatRelativeTime(item.created_at))}</div>
          </div>
        `
      )
      .join("");
  }

  function populateCategorySelect() {
    const select = $("#docCategorySelect");
    const current = select.value;
    const options = [];
    getRootCategories().forEach((root) => {
      options.push(`<option value="${root.id}">${escapeHtml(root.icon)} ${escapeHtml(root.name)}</option>`);
      getChildCategories(root.id).forEach((sub) => {
        options.push(
          `<option value="${sub.id}">&nbsp;&nbsp;↳ ${escapeHtml(sub.icon)} ${escapeHtml(sub.name)}</option>`
        );
      });
    });
    select.innerHTML = options.join("");
    if (current && state.categories.some((c) => String(c.id) === String(current))) {
      select.value = current;
    }
  }

  function populateParentCategorySelect(excludeCatId = null) {
    const select = $("#catParentSelect");
    const roots = getRootCategories().filter((c) => c.id !== excludeCatId);
    select.innerHTML =
      `<option value="">— Thư mục gốc (Môn học chính) —</option>` +
      roots
        .map((r) => `<option value="${r.id}">${escapeHtml(r.icon)} ${escapeHtml(r.name)}</option>`)
        .join("");
  }

  function filterDocuments(docs) {
    const q = state.searchQuery.trim().toLowerCase();
    const kind = state.kindFilter;
    return docs.filter((doc) => {
      if (q) {
        const hay = [
          doc.title,
          doc.description,
          doc.category_name,
          doc.parent_category_name,
          doc.category_path,
          ...(doc.tags || []),
          ...(doc.attachments || []).map((a) => a.original_name),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (kind && kind !== "all") {
        if (kind === "link") {
          if (!doc.external_url) return false;
        } else if (!(doc.attachments || []).some((a) => a.file_kind === kind)) {
          return false;
        }
      }
      return true;
    });
  }

  function getDocPrimaryKind(doc) {
    if (doc.attachments && doc.attachments.length > 0) {
      return doc.attachments[0].file_kind;
    }
    if (doc.external_url) return "video";
    return "other";
  }

  function cardHTML(doc) {
    const isFav = state.favorites.has(doc.id);
    const isDone = state.doneDocs.has(doc.id);
    const primaryKind = getDocPrimaryKind(doc);
    const kindIcon = doc.attachments.length ? KIND_ICONS[primaryKind] || "📎" : doc.external_url ? "🔗" : "📄";
    const kindLabel = doc.attachments.length ? KIND_LABELS[primaryKind] || "Tệp" : doc.external_url ? "Liên kết" : "Ghi chú";

    const firstFile = doc.attachments[0] || null;
    const fileCount = doc.attachments.length;
    const sizeText = fileCount ? formatBytes(doc.total_size) : "Không tệp";
    const filesLabel = fileCount > 1 ? `${fileCount} tệp · ${sizeText}` : fileCount === 1 ? sizeText : "Liên kết ngoài";

    const primaryActionHtml = firstFile
      ? fileCount === 1
        ? `<a class="mini-btn primary" href="${firstFile.download_url}" download="${escapeHtml(firstFile.original_name)}" data-action="download" data-doc-id="${doc.id}">⬇️ Tải về</a>`
        : `<a class="mini-btn primary" href="${IS_STATIC ? "#" : `/api/documents/${doc.id}/download-zip`}" data-action="${IS_STATIC ? "download-zip-static" : "download"}" data-doc-id="${doc.id}">📦 Tải (${fileCount})</a>`
      : doc.external_url
        ? `<button type="button" class="mini-btn primary" data-action="preview" data-doc-id="${doc.id}">🎬 Mở liên kết</button>`
        : `<button type="button" class="mini-btn primary" data-action="preview" data-doc-id="${doc.id}">👁️ Chi tiết</button>`;

    return `
      <article class="card${doc.is_draft ? " is-draft" : ""}" data-doc-id="${doc.id}">
        <div class="card-top">
          <div class="card-badges">
            <span class="badge badge-${escapeHtml(doc.badge_color || "green")}">${escapeHtml(doc.badge_label || "Tài liệu")}</span>
            <span class="badge badge-soft">${kindIcon} ${escapeHtml(kindLabel)}</span>
            ${doc.is_pinned ? `<span class="badge badge-soft" title="Đã ghim">📌</span>` : ""}
            ${doc.is_draft ? `<span class="badge badge-amber">NHÁP</span>` : ""}
          </div>
          <button type="button" class="card-star${isFav ? " on" : ""}" data-action="fav" data-doc-id="${doc.id}" title="Lưu yêu thích" aria-label="Lưu yêu thích">
            ${isFav ? "★" : "☆"}
          </button>
        </div>

        <h4>${escapeHtml(doc.title)}</h4>
        <p class="card-desc">${escapeHtml(doc.description || `${doc.category_icon} ${doc.category_path || doc.category_name}`)}</p>
        <div class="card-views mono" data-views-doc-id="${doc.id}" title="Số lượt xem tài liệu">
          <span aria-hidden="true">👁️</span>
          <span class="card-views-num">${Number(doc.views_count || 0)}</span>
          <span>lượt xem</span>
        </div>

        <div class="tags">
          ${(doc.tags || []).slice(0, 4).map((t) => `<span>#${escapeHtml(t)}</span>`).join("")}
        </div>

        <div class="card-meta mono">
          <span>${escapeHtml(filesLabel)}</span>
          <span>${isDone ? "✓ Đã xem · " : ""}⬇ ${doc.downloads_count}</span>
        </div>

        <div class="card-foot">
          <button type="button" class="mini-btn" data-action="preview" data-doc-id="${doc.id}">👁️ Xem trước</button>
          ${primaryActionHtml}
          ${
            state.isAdmin
              ? `<button type="button" class="mini-btn mini-icon-btn" data-action="edit" data-doc-id="${doc.id}" title="Chỉnh sửa">✏️</button>`
              : ""
          }
        </div>
      </article>
    `;
  }

  function tableHTML(docs) {
    return `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Tài liệu</th>
              <th>Thư mục</th>
              <th>Tệp / Dung lượng</th>
              <th>Lượt xem</th>
              <th>Lượt tải</th>
              <th>Cập nhật</th>
              <th>Thao tác</th>
            </tr>
          </thead>
          <tbody>
            ${docs
              .map((doc) => {
                const isFav = state.favorites.has(doc.id);
                const firstFile = doc.attachments[0] || null;
                const count = doc.attachments.length;
                const fileCell = count
                  ? `${count} tệp (${formatBytes(doc.total_size)})`
                  : doc.external_url
                    ? "Liên kết ngoài"
                    : "Ghi chú";
                const dlBtn = firstFile
                  ? count > 1
                    ? `<a class="mini-btn primary" href="${IS_STATIC ? "#" : `/api/documents/${doc.id}/download-zip`}" data-action="${IS_STATIC ? "download-zip-static" : "download"}" data-doc-id="${doc.id}">⬇ Tải</a>`
                    : `<a class="mini-btn primary" href="${firstFile.download_url}" download="${escapeHtml(firstFile.original_name)}" data-action="download" data-doc-id="${doc.id}">⬇ Tải</a>`
                  : "";
                return `
                  <tr data-doc-id="${doc.id}">
                    <td>
                      <div style="display:flex;align-items:center;gap:8px;">
                        <button type="button" class="card-star${isFav ? " on" : ""}" data-action="fav" data-doc-id="${doc.id}" title="Lưu yêu thích" aria-label="Lưu yêu thích">${isFav ? "★" : "☆"}</button>
                        <div>
                          <div style="font-weight:600;">${escapeHtml(doc.title)}</div>
                          <div style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap;">
                            <span class="badge badge-${escapeHtml(doc.badge_color)}">${escapeHtml(doc.badge_label)}</span>
                            ${doc.is_draft ? `<span class="badge badge-amber">NHÁP</span>` : ""}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>${escapeHtml(doc.category_icon)} ${escapeHtml(doc.category_name)}</td>
                    <td class="mono">${escapeHtml(fileCell)}</td>
                    <td class="mono" data-views-doc-id="${doc.id}">👁️ <span class="card-views-num">${Number(doc.views_count || 0)}</span></td>
                    <td class="mono">${doc.downloads_count}</td>
                    <td class="mono">${escapeHtml(formatDate(doc.updated_at))}</td>
                    <td>
                      <div style="display:flex;gap:6px;">
                        <button type="button" class="mini-btn" data-action="preview" data-doc-id="${doc.id}">👁️ Xem</button>
                        ${dlBtn}
                        ${
                          state.isAdmin
                            ? `<button type="button" class="mini-btn mini-icon-btn" data-action="edit" data-doc-id="${doc.id}" title="Sửa">✏️</button>`
                            : ""
                        }
                      </div>
                    </td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  function renderAll() {
    updateNavSelection();
    syncKindChipBars();
    if (state.nav === "home") {
      showPage("home");
      renderHomePage();
    } else if (state.nav === "favorites") {
      showPage("favorites");
      renderFavoritesPage();
    } else {
      showPage("catalog");
      renderCatalogPage();
    }
    updateNavCounts();
  }

  function showPage(name) {
    $$(".page").forEach((p) => p.classList.remove("active"));
    $(`#page-${name}`).classList.add("active");
  }

  function updateNavSelection() {
    $$(".nav-item").forEach((el) => {
      const nav = el.getAttribute("data-nav");
      const catId = Number(el.getAttribute("data-cat-id"));
      const isMatch =
        nav === state.nav && (nav !== "category" || catId === state.activeCategoryId);
      el.classList.toggle("active", isMatch);
    });
  }

  function syncKindChipBars() {
    $$(".kind-chip").forEach((chip) => {
      chip.classList.toggle("active", chip.getAttribute("data-kind") === state.kindFilter);
    });
  }

  function folderCardHTML(cat, { showChildrenSummary = false } = {}) {
    const children = showChildrenSummary ? getChildCategories(cat.id) : [];
    const docTotal = cat.parent_id ? (cat.direct_doc_count ?? cat.doc_count ?? 0) : (cat.doc_count ?? 0);
    const badgeText =
      showChildrenSummary && children.length > 0
        ? `${children.length} nhánh · ${docTotal} bài`
        : `${docTotal} tài liệu`;
    const fallbackDesc =
      showChildrenSummary && children.length > 0
        ? `Gồm: ${children.map((c) => c.name).join(", ")}`
        : `Xem tất cả tài liệu, chuyên đề trong ${cat.name}`;

    return `
      <div class="folder-card" data-open-cat="${cat.id}">
        <div class="folder-card-top">
          <div class="folder-card-icon">${escapeHtml(cat.icon)}</div>
          <span class="folder-card-count mono">${escapeHtml(badgeText)}</span>
        </div>
        <h4>${escapeHtml(cat.name)}</h4>
        <p>${escapeHtml(cat.description || fallbackDesc)}</p>
        <div class="folder-card-foot">
          <span>Mở thư mục →</span>
          ${
            state.isAdmin
              ? `<div class="folder-card-actions">
                   <button type="button" class="icon-btn" style="width:28px;height:28px;font-size:12px;" data-upload-cat-id="${cat.id}" title="Đăng tài liệu vào mục này">＋</button>
                   <button type="button" class="icon-btn" style="width:28px;height:28px;font-size:12px;" data-edit-cat-id="${cat.id}" title="Sửa thư mục">✏️</button>
                 </div>`
              : ""
          }
        </div>
      </div>
    `;
  }

  function renderHomePage() {
    const filtered = filterDocuments(state.documents);
    const host = $("#homeSections");
    const roots = getRootCategories();
    const blocks = [];

    if (state.kindFilter === "all" && roots.length) {
      blocks.push(`
        <div class="section-head">
          <h3>🗂️ Danh mục môn học &amp; Kho tài liệu</h3>
          <button type="button" class="section-link" data-jump-nav="all">Tất cả tài liệu →</button>
        </div>
        <div class="folder-grid">
          ${roots.map((cat) => folderCardHTML(cat, { showChildrenSummary: true })).join("")}
        </div>
      `);
    }

    if (!filtered.length) {
      if (state.kindFilter !== "all" || !roots.length) {
        blocks.push(`
          <div class="empty">
            <div class="ic">📭</div>
            <p>Chưa có tài liệu nào khớp bộ lọc hiện tại.</p>
            ${state.isAdmin ? `<button type="button" class="btn btn-primary" id="homeEmptyUploadBtn">＋ Tải tài liệu lên</button>` : ""}
          </div>
        `);
      }
      host.innerHTML = blocks.join("");
      const btn = $("#homeEmptyUploadBtn");
      if (btn) btn.addEventListener("click", () => openDocModal());
      return;
    }

    const pinned = filtered.filter((d) => d.is_pinned);
    if (pinned.length) {
      blocks.push(`
        <div class="section-head">
          <h3>📌 Tài liệu nổi bật &amp; Ghim</h3>
          <button type="button" class="section-link" data-jump-nav="all">Xem tất cả →</button>
        </div>
        <div class="scroll-row">
          ${pinned.slice(0, 10).map(cardHTML).join("")}
        </div>
      `);
    }

    if (state.kindFilter !== "all") {
      const recent = [...filtered].sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
      blocks.push(`
        <div class="section-head">
          <h3>🔎 Tài liệu phù hợp bộ lọc</h3>
          <button type="button" class="section-link" data-jump-nav="all">Mở toàn bộ kho →</button>
        </div>
        <div class="scroll-row">
          ${recent.slice(0, 12).map(cardHTML).join("")}
        </div>
      `);
    }

    host.innerHTML = blocks.join("");
  }

  function renderCatalogPage() {
    let baseDocs = state.documents;
    let title = "📚 Tất cả tài liệu";
    let desc = "Duyệt, lọc và tải xuống toàn bộ tài liệu trong kho.";
    let activeCat = null;
    let parentCat = null;
    let branches = [];
    let isFolderOverview = false;
    const hasFilterActive = state.kindFilter !== "all" || state.searchQuery.trim() !== "";

    const breadcrumbEl = $("#catalogBreadcrumb");
    const branchBarEl = $("#branchBar");
    const subfoldersEl = $("#subfoldersSection");
    const toolbarEl = $("#catalogToolbar");
    const container = $("#catalogContainer");
    const empty = $("#catalogEmpty");

    if (state.nav === "category" && state.activeCategoryId) {
      activeCat = state.categories.find((c) => c.id === state.activeCategoryId) || null;
      if (activeCat) {
        title = `${activeCat.icon} ${activeCat.name}`;
        desc = activeCat.description || "";
        if (activeCat.parent_id) {
          parentCat = state.categories.find((c) => c.id === activeCat.parent_id) || null;
          baseDocs = state.documents.filter((d) => d.category_id === activeCat.id);
        } else {
          branches = getChildCategories(activeCat.id);
          const childIds = new Set(branches.map((c) => c.id));
          if (state.parentViewMode === "flat" || hasFilterActive) {
            baseDocs = state.documents.filter(
              (d) => d.category_id === activeCat.id || childIds.has(d.category_id)
            );
          } else {
            isFolderOverview = branches.length > 0;
            baseDocs = state.documents.filter((d) => d.category_id === activeCat.id);
          }
        }
      }
    }

    if (activeCat && parentCat) {
      breadcrumbEl.hidden = false;
      breadcrumbEl.innerHTML = `
        <button type="button" class="breadcrumb-btn" data-jump-cat-id="${parentCat.id}">
          ${escapeHtml(parentCat.icon)} ${escapeHtml(parentCat.name)}
        </button>
        <span>/</span>
        <span>${escapeHtml(activeCat.icon)} ${escapeHtml(activeCat.name)}</span>
      `;
    } else {
      breadcrumbEl.hidden = true;
      breadcrumbEl.innerHTML = "";
    }

    // Branch bar
    const rootContext = parentCat || (activeCat && !activeCat.parent_id ? activeCat : null);
    if (rootContext) {
      const siblingBranches = getChildCategories(rootContext.id);
      const allInRootCount = state.documents.filter(
        (d) => d.category_id === rootContext.id || siblingBranches.some((b) => b.id === d.category_id)
      ).length;

      if (parentCat) {
        // Inside a branch (e.g. THPT or ĐGNL) -> show Back + sibling tabs
        const pills = [
          `<button type="button" class="branch-pill" data-back-root="${rootContext.id}">
             ← Quay lại ${escapeHtml(rootContext.name)}
           </button>`,
        ];
        siblingBranches.forEach((b) => {
          const isCur = activeCat && activeCat.id === b.id ? " active" : "";
          const bCount = b.direct_doc_count ?? b.doc_count ?? 0;
          pills.push(
            `<button type="button" class="branch-pill${isCur}" data-branch-id="${b.id}">
               ${escapeHtml(b.icon)} ${escapeHtml(b.name)} <span class="mono">(${bCount})</span>
             </button>`
          );
        });
        if (state.isAdmin) {
          pills.push(
            `<button type="button" class="branch-pill add-branch" data-add-branch-parent="${rootContext.id}">
               ＋ Thêm nhánh
             </button>`
          );
        }
        branchBarEl.hidden = false;
        branchBarEl.innerHTML = pills.join("");
      } else if (siblingBranches.length || state.isAdmin) {
        // Viewing root folder (e.g. TOÁN) -> toggle Folder Cards vs Flat Combined
        const pills = [
          `<button type="button" class="branch-pill${state.parentViewMode === "folders" ? " active" : ""}" data-parent-view="folders" data-root-id="${rootContext.id}">
             📂 Thư mục nhánh <span class="mono">(${siblingBranches.length})</span>
           </button>`,
        ];
        if (siblingBranches.length > 0 && allInRootCount > 0) {
          pills.push(
            `<button type="button" class="branch-pill${state.parentViewMode === "flat" ? " active" : ""}" data-parent-view="flat" data-root-id="${rootContext.id}">
               🔎 Xem gộp tất cả <span class="mono">(${allInRootCount})</span>
             </button>`
          );
        }
        if (state.isAdmin) {
          pills.push(
            `<button type="button" class="branch-pill add-branch" data-add-branch-parent="${rootContext.id}">
               ＋ Thêm nhánh (THPT, ĐGNL...)
             </button>`
          );
        }
        branchBarEl.hidden = false;
        branchBarEl.innerHTML = pills.join("");
      } else {
        branchBarEl.hidden = true;
        branchBarEl.innerHTML = "";
      }
    } else {
      branchBarEl.hidden = true;
      branchBarEl.innerHTML = "";
    }

    // Subfolder cards grid on Parent Folder page (default clean folder view)
    if (isFolderOverview && activeCat) {
      subfoldersEl.hidden = false;
      const addCard = state.isAdmin
        ? `
          <div class="folder-card folder-card-add" data-add-branch-card="${activeCat.id}">
            <div style="font-size:26px;">＋</div>
            <div><strong>Tạo thư mục nhánh mới</strong></div>
            <div style="font-size:12px;">Vd: THPT, ĐGNL, HSA, Chuyên đề...</div>
          </div>
        `
        : "";
      subfoldersEl.innerHTML = `
        <div class="subfolders-head">
          <h4>🌿 Chọn thư mục trong ${escapeHtml(activeCat.name)}</h4>
          <span class="mono" style="font-size:12px;color:var(--text-soft);">${branches.length} thư mục nhánh</span>
        </div>
        <div class="folder-grid">
          ${branches.map((b) => folderCardHTML(b)).join("")}
          ${addCard}
        </div>
      `;
    } else {
      subfoldersEl.hidden = true;
      subfoldersEl.innerHTML = "";
    }

    const docs = filterDocuments(baseDocs);
    const totalCountDisplay =
      activeCat && !activeCat.parent_id && isFolderOverview
        ? `${branches.length} nhánh · ${activeCat.doc_count} tài liệu`
        : `${docs.length} tài liệu`;

    $("#catalogTitle").textContent = title;
    $("#catalogDesc").textContent = desc;
    $("#catalogCount").textContent = totalCountDisplay;

    const doneCount = docs.filter((d) => state.doneDocs.has(d.id)).length;
    const pct = docs.length ? Math.round((doneCount / docs.length) * 100) : 0;
    $("#catalogProgress").textContent = `${pct}% đã xem · ${doneCount}/${docs.length}`;

    const rootCount = getRootCategories().length;
    $("#addBranchBtn").hidden = !(activeCat && !activeCat.parent_id);
    $("#editCategoryBtn").hidden = !activeCat;
    $("#deleteCategoryBtn").hidden = !activeCat || (!activeCat.parent_id && rootCount <= 1);
    $("#emptyAddBranchBtn").hidden = !(activeCat && !activeCat.parent_id);

    // On parent folder overview: if there are NO direct docs outside branches, keep UI clean without empty doc list/toolbar
    if (isFolderOverview && baseDocs.length === 0 && !hasFilterActive) {
      toolbarEl.hidden = true;
      container.innerHTML = "";
      empty.hidden = true;
      return;
    }

    toolbarEl.hidden = !docs.length && !hasFilterActive;
    if (!docs.length) {
      container.innerHTML = "";
      empty.hidden = false;
      $("#catalogEmptyText").textContent = activeCat && !activeCat.parent_id
        ? `Thư mục ${activeCat.name} chưa có mục nhánh hoặc tài liệu nào.`
        : "Chưa có tài liệu nào phù hợp bộ lọc hiện tại.";
      return;
    }

    empty.hidden = true;
    const directLabel = isFolderOverview
      ? `<div class="direct-docs-label">📄 Tài liệu chung ngoài nhánh (${docs.length})</div>`
      : "";
    container.innerHTML =
      directLabel +
      (state.viewMode === "table"
        ? tableHTML(docs)
        : `<div class="card-grid">${docs.map(cardHTML).join("")}</div>`);
  }

  function renderFavoritesPage() {
    const favDocs = filterDocuments(state.documents.filter((d) => state.favorites.has(d.id)));
    $("#favPageCount").textContent = `${favDocs.length} tài liệu`;
    const grid = $("#favGrid");
    const empty = $("#favEmpty");
    if (!favDocs.length) {
      grid.innerHTML = "";
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    grid.innerHTML = favDocs.map(cardHTML).join("");
  }

  // ---- STATIC CLIENT-SIDE ZIP BUILDER (FOR GITHUB PAGES) ----
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32Bytes(u8) {
    let crc = 0xffffffff;
    for (let i = 0; i < u8.length; i++) {
      crc = CRC_TABLE[(crc ^ u8[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildStoreZipBlob(entries) {
    const encoder = new TextEncoder();
    const localChunks = [];
    const centralChunks = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = encoder.encode(entry.name);
      const data = entry.data;
      const crc = crc32Bytes(data);

      const localHeader = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(localHeader.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint32(10, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      localHeader.set(nameBytes, 30);

      const centralHeader = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(centralHeader.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint32(12, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      centralHeader.set(nameBytes, 46);

      localChunks.push(localHeader, data);
      centralChunks.push(centralHeader);
      offset += localHeader.length + data.length;
    }

    const centralSize = centralChunks.reduce((acc, part) => acc + part.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localChunks, ...centralChunks, eocd], { type: "application/zip" });
  }

  async function downloadStaticDocumentZip(doc) {
    if (!doc || !Array.isArray(doc.attachments) || !doc.attachments.length) return;
    showToast(`Đang đóng gói ${doc.attachments.length} tệp thành .zip...`);
    const usedNames = new Map();
    const entries = [];
    const failedAtts = [];

    for (const att of doc.attachments) {
      if (!att.download_url) {
        failedAtts.push(att);
        continue;
      }
      let arc = att.original_name || "file";
      const seen = (usedNames.get(arc) || 0) + 1;
      usedNames.set(arc, seen);
      if (seen > 1) {
        const dotIdx = arc.lastIndexOf(".");
        arc = dotIdx > 0 ? `${arc.slice(0, dotIdx)}_${seen}${arc.slice(dotIdx)}` : `${arc}_${seen}`;
      }
      try {
        const resp = await fetch(att.download_url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const buf = await resp.arrayBuffer();
        entries.push({ name: arc, data: new Uint8Array(buf) });
      } catch {
        failedAtts.push(att);
      }
    }

    if (entries.length) {
      const zipBlob = buildStoreZipBlob(entries);
      const safeName = String(doc.title || "tai-lieu")
        .trim()
        .replace(/[<>:"/\\|?*]+/g, "_")
        .slice(0, 80) || "tai-lieu";
      const blobUrl = URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = `${safeName}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    }

    if (failedAtts.length) {
      showToast(
        entries.length
          ? `Đã tạo .zip (${entries.length} tệp); ${failedAtts.length} tệp ngoài cần tải riêng.`
          : "Không thể gộp tệp ngoài vào .zip — vui lòng bấm tải từng tệp trong danh sách.",
        true
      );
    }
  }

  // ---- PREVIEW MODAL ----
  async function openPreviewModal(docId) {
    const localDoc = state.documents.find((d) => d.id === docId);
    if (!localDoc) return;
    state.previewDoc = localDoc;
    renderPreviewModalContent(localDoc);
    $("#previewModal").classList.add("active");

    if (IS_STATIC) {
      const localViews = loadLocalViewsMap();
      localViews[docId] = Math.max(0, Number(localViews[docId] || 0)) + 1;
      saveLocalViewsMap(localViews);
      const optimisticCount = Math.max(0, Number(localDoc.views_count || 0)) + 1;
      syncDocViewsInDOM(docId, optimisticCount);

      const remoteVal = await fetchAbacusCount(docId, "hit");
      if (remoteVal !== null) {
        const baseViews = Math.max(0, Number(localDoc._base_views_count ?? 0));
        const merged = Math.max(baseViews + remoteVal, optimisticCount);
        syncDocViewsInDOM(docId, merged);
      }
      return;
    }

    try {
      const fresh = await apiFetch(`/api/documents/${docId}`);
      state.previewDoc = fresh;
      const idx = state.documents.findIndex((d) => d.id === docId);
      if (idx !== -1) state.documents[idx] = fresh;
      renderPreviewModalContent(fresh, false);
      syncDocViewsInDOM(docId, fresh.views_count);
    } catch {
      // Keep local snapshot if view counter increment fails
    }
  }

  function renderPreviewModalContent(doc, includeStage = true) {
    $("#pvCategory").textContent = `${doc.category_icon} ${doc.category_path || doc.category_name}`;
    $("#pvTitle").textContent = doc.title;

    const isFav = state.favorites.has(doc.id);
    $("#pvFavBtn").textContent = isFav ? "★" : "☆";
    $("#pvFavBtn").style.color = isFav ? "var(--accent-soft)" : "";

    const isDone = state.doneDocs.has(doc.id);
    $("#pvDoneBtn").classList.toggle("active", isDone);
    $("#pvDoneBtn").textContent = isDone ? "✓ Đã xem" : "✓ Đánh dấu đã xem";

    const badges = [
      `<span class="badge badge-${escapeHtml(doc.badge_color)}">${escapeHtml(doc.badge_label)}</span>`,
    ];
    if (doc.is_pinned) badges.push(`<span class="badge badge-soft">📌 Ghim</span>`);
    if (doc.is_draft) badges.push(`<span class="badge badge-amber">NHÁP</span>`);
    $("#pvBadges").innerHTML = badges.join("");

    $("#pvDesc").textContent = doc.description || "Không có mô tả thêm.";
    $("#pvTags").innerHTML = (doc.tags || []).map((t) => `<span>#${escapeHtml(t)}</span>`).join("");
    $("#pvStats").textContent = `👁️ ${doc.views_count} lượt xem · ⬇ ${doc.downloads_count} lượt tải · Cập nhật ${formatDate(doc.updated_at)}`;

    const zipBtn = $("#pvDownloadZipBtn");
    if (doc.attachments.length > 1) {
      zipBtn.hidden = false;
      zipBtn.href = IS_STATIC ? "#" : `/api/documents/${doc.id}/download-zip`;
      zipBtn.setAttribute("data-action", IS_STATIC ? "download-zip-static" : "download");
      zipBtn.setAttribute("data-doc-id", String(doc.id));
    } else {
      zipBtn.hidden = true;
    }

    // Choose default target if none or invalid
    if (!state.previewTarget) {
      if (doc.attachments.length) {
        state.previewTarget = { type: "file", id: doc.attachments[0].id };
      } else if (doc.external_url) {
        state.previewTarget = { type: "url" };
      } else {
        state.previewTarget = { type: "empty" };
      }
    }

    const fileRows = doc.attachments.map((att) => {
      const active =
        state.previewTarget && state.previewTarget.type === "file" && state.previewTarget.id === att.id
          ? " active"
          : "";
      const storageBadge =
        att.storage_backend === "r2"
          ? `<span class="pv-storage-tag" title="Lưu trên Cloudflare R2">☁️ R2</span>`
          : "";
      return `
        <div class="pv-file-row${active}" data-pv-type="file" data-file-id="${att.id}">
          <span>${KIND_ICONS[att.file_kind] || "📎"}</span>
          <div class="pv-file-info">
            <div class="pv-file-name">${escapeHtml(att.original_name)}</div>
            <div class="pv-file-sub mono">${escapeHtml(att.file_ext.toUpperCase() || "FILE")} · ${formatBytes(att.file_size)}${storageBadge}</div>
          </div>
          <a class="icon-btn" href="${att.download_url}" download="${escapeHtml(att.original_name)}" data-action="download-inline" data-doc-id="${doc.id}" title="Tải tệp này" aria-label="Tải tệp ${escapeHtml(att.original_name)}">⬇</a>
        </div>
      `;
    });

    if (doc.external_url) {
      const active = state.previewTarget && state.previewTarget.type === "url" ? " active" : "";
      fileRows.push(`
        <div class="pv-file-row${active}" data-pv-type="url">
          <span>🔗</span>
          <div class="pv-file-info">
            <div class="pv-file-name">Video / Liên kết ngoài</div>
            <div class="pv-file-sub">${escapeHtml(doc.external_url)}</div>
          </div>
          <a class="icon-btn" href="${escapeHtml(doc.external_url)}" target="_blank" rel="noopener noreferrer" title="Mở tab mới">↗</a>
        </div>
      `);
    }

    $("#pvFileList").innerHTML =
      fileRows.length
        ? fileRows.join("")
        : `<div class="muted-text" style="margin:0;">Chưa có tệp đính kèm nào.</div>`;

    if (includeStage) {
      renderPreviewStage(doc);
    }
  }

  let pdfJsLoadPromise = null;
  let activePdfRenderToken = 0;
  let activePdfCleanup = null;

  function shouldUseInlinePdfJs() {
    const ua = navigator.userAgent || "";
    const isMobileUA = /Android|iPhone|iPad|iPod|Mobile|Tablet|IEMobile|Opera Mini/i.test(ua);
    const isIPadOS = navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua);
    const isNarrowTouch =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 960px) and (pointer: coarse)").matches;
    const nativeDisabled = typeof navigator.pdfViewerEnabled === "boolean" && !navigator.pdfViewerEnabled;
    return isMobileUA || isIPadOS || isNarrowTouch || nativeDisabled;
  }

  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (pdfJsLoadPromise) return pdfJsLoadPromise;
    const basePrefix = IS_STATIC ? "./static/vendor/pdfjs/" : "/static/vendor/pdfjs/";
    const libUrl = new URL(`${basePrefix}pdf.min.js`, window.location.href).href;
    const workerUrl = new URL(`${basePrefix}pdf.worker.min.js`, window.location.href).href;

    pdfJsLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = libUrl;
      script.async = true;
      script.onload = () => {
        if (!window.pdfjsLib) {
          pdfJsLoadPromise = null;
          reject(new Error("Không thể khởi tạo trình xem PDF."));
          return;
        }
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
        resolve(window.pdfjsLib);
      };
      script.onerror = () => {
        pdfJsLoadPromise = null;
        reject(new Error("Không thể tải thư viện xem PDF."));
      };
      document.head.appendChild(script);
    });
    return pdfJsLoadPromise;
  }

  function cleanupActivePdf() {
    activePdfRenderToken += 1;
    if (typeof activePdfCleanup === "function") {
      try {
        activePdfCleanup();
      } catch {
        // Ignore cleanup errors
      }
      activePdfCleanup = null;
    }
  }

  async function renderPdfJsViewer(stage, att, doc) {
    const token = ++activePdfRenderToken;
    const pdfUrl = new URL(att.preview_url, window.location.href).href;
    const downloadUrl = escapeHtml(att.download_url || att.preview_url);
    const fileName = escapeHtml(att.original_name || "tai-lieu.pdf");

    stage.innerHTML = `
      <div class="pdf-viewer-shell">
        <div class="pdf-toolbar">
          <div class="pdf-toolbar-group">
            <span class="pdf-page-pill mono" id="pdfPageIndicator">Đang tải...</span>
          </div>
          <div class="pdf-toolbar-group">
            <button type="button" class="pdf-tool-btn" id="pdfZoomOutBtn" title="Thu nhỏ" aria-label="Thu nhỏ PDF">−</button>
            <span class="pdf-zoom-val mono" id="pdfZoomVal">100%</span>
            <button type="button" class="pdf-tool-btn" id="pdfZoomInBtn" title="Phóng to" aria-label="Phóng to PDF">＋</button>
            <button type="button" class="pdf-tool-btn" id="pdfZoomFitBtn" title="Vừa chiều ngang">Vừa</button>
          </div>
          <div class="pdf-toolbar-group">
            <a class="pdf-tool-btn" href="${escapeHtml(pdfUrl)}" target="_blank" rel="noopener noreferrer" title="Mở toàn màn hình" aria-label="Mở PDF ở tab mới">↗</a>
            <a class="pdf-tool-btn" href="${downloadUrl}" download="${fileName}" data-action="download-inline" data-doc-id="${doc.id}" title="Tải về" aria-label="Tải PDF về máy">⬇</a>
          </div>
        </div>
        <div class="pdf-viewport" id="pdfViewport">
          <div class="pdf-status-box">Đang mở tài liệu PDF...</div>
        </div>
      </div>
    `;

    try {
      const pdfjsLib = await loadPdfJs();
      if (token !== activePdfRenderToken) return;

      const loadingTask = pdfjsLib.getDocument({
        url: pdfUrl,
        isEvalSupported: false,
      });

      let pdfDoc = null;
      let observer = null;
      let resizeTimer = null;
      let onResize = null;
      let destroyed = false;

      activePdfCleanup = () => {
        destroyed = true;
        if (observer) observer.disconnect();
        if (resizeTimer) clearTimeout(resizeTimer);
        if (onResize) window.removeEventListener("resize", onResize);
        if (loadingTask && typeof loadingTask.destroy === "function") {
          loadingTask.destroy().catch(() => {});
        }
        if (pdfDoc && typeof pdfDoc.destroy === "function") {
          pdfDoc.destroy().catch(() => {});
        }
      };

      pdfDoc = await loadingTask.promise;
      if (destroyed || token !== activePdfRenderToken) {
        pdfDoc.destroy().catch(() => {});
        return;
      }

      const numPages = pdfDoc.numPages;
      const viewportEl = $("#pdfViewport");
      const pageIndicator = $("#pdfPageIndicator");
      const zoomValEl = $("#pdfZoomVal");
      if (!viewportEl) return;

      const firstPage = await pdfDoc.getPage(1);
      if (destroyed || token !== activePdfRenderToken) return;
      const firstBaseVp = firstPage.getViewport({ scale: 1 });

      let zoomFactor = 1.0;
      let renderEpoch = 0;

      const updatePageIndicator = () => {
        if (!pageIndicator || !viewportEl) return;
        const slots = viewportEl.querySelectorAll(".pdf-page-slot");
        if (!slots.length) return;
        const vpTop = viewportEl.getBoundingClientRect().top + 36;
        let current = 1;
        for (let i = 0; i < slots.length; i += 1) {
          if (slots[i].getBoundingClientRect().top <= vpTop) {
            current = i + 1;
          } else {
            break;
          }
        }
        pageIndicator.textContent = `${current} / ${numPages}`;
      };

      const renderPageSlot = async (slot, pageNum, scale, epoch) => {
        if (destroyed || token !== activePdfRenderToken || epoch !== renderEpoch) return;
        if (slot.dataset.renderedEpoch === String(epoch) || slot.dataset.renderingEpoch === String(epoch)) {
          return;
        }
        slot.dataset.renderingEpoch = String(epoch);
        try {
          const page = await pdfDoc.getPage(pageNum);
          if (destroyed || token !== activePdfRenderToken || epoch !== renderEpoch) return;
          const cssVp = page.getViewport({ scale });
          const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
          const renderVp = page.getViewport({ scale: scale * dpr });

          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.floor(renderVp.width));
          canvas.height = Math.max(1, Math.floor(renderVp.height));
          const ctx = canvas.getContext("2d", { alpha: false });
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          await page.render({ canvasContext: ctx, viewport: renderVp }).promise;
          if (destroyed || token !== activePdfRenderToken || epoch !== renderEpoch) return;

          slot.style.width = `${Math.round(cssVp.width)}px`;
          slot.style.height = `${Math.round(cssVp.height)}px`;
          slot.innerHTML = "";
          slot.appendChild(canvas);
          slot.dataset.renderedEpoch = String(epoch);
        } catch {
          if (!destroyed && token === activePdfRenderToken && epoch === renderEpoch) {
            slot.innerHTML = `<div class="pdf-page-loading">Không thể hiển thị trang ${pageNum}</div>`;
          }
        } finally {
          delete slot.dataset.renderingEpoch;
        }
      };

      const buildPages = () => {
        renderEpoch += 1;
        const epoch = renderEpoch;
        if (observer) observer.disconnect();

        const availWidth = Math.max(260, viewportEl.clientWidth - 20);
        const fitScale = availWidth / firstBaseVp.width;
        const scale = Math.max(0.35, fitScale * zoomFactor);
        const estWidth = Math.round(firstBaseVp.width * scale);
        const estHeight = Math.round(firstBaseVp.height * scale);

        zoomValEl.textContent = `${Math.round(zoomFactor * 100)}%`;
        pageIndicator.textContent = `1 / ${numPages}`;
        viewportEl.innerHTML = "";

        const slots = [];
        for (let p = 1; p <= numPages; p += 1) {
          const slot = document.createElement("div");
          slot.className = "pdf-page-slot";
          slot.dataset.pageNum = String(p);
          slot.style.width = `${estWidth}px`;
          slot.style.height = `${estHeight}px`;
          slot.innerHTML = `<div class="pdf-page-loading mono">Đang hiển thị trang ${p}...</div>`;
          viewportEl.appendChild(slot);
          slots.push(slot);
        }

        if (typeof IntersectionObserver === "function") {
          observer = new IntersectionObserver(
            (entries) => {
              entries.forEach((entry) => {
                if (entry.isIntersecting) {
                  const slot = entry.target;
                  const p = Number(slot.dataset.pageNum);
                  renderPageSlot(slot, p, scale, epoch);
                }
              });
            },
            { root: viewportEl, rootMargin: "450px 0px" }
          );
          slots.forEach((slot) => observer.observe(slot));
        } else {
          slots.forEach((slot) => renderPageSlot(slot, Number(slot.dataset.pageNum), scale, epoch));
        }

        // Eagerly render first 2 pages right away for instant display
        slots.slice(0, 2).forEach((slot) => renderPageSlot(slot, Number(slot.dataset.pageNum), scale, epoch));
      };

      viewportEl.addEventListener("scroll", updatePageIndicator, { passive: true });
      $("#pdfZoomOutBtn").addEventListener("click", () => {
        zoomFactor = Math.max(0.6, Number((zoomFactor - 0.2).toFixed(2)));
        buildPages();
      });
      $("#pdfZoomInBtn").addEventListener("click", () => {
        zoomFactor = Math.min(2.4, Number((zoomFactor + 0.2).toFixed(2)));
        buildPages();
      });
      $("#pdfZoomFitBtn").addEventListener("click", () => {
        zoomFactor = 1.0;
        buildPages();
      });

      let lastWidth = viewportEl.clientWidth;
      onResize = () => {
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          if (destroyed || token !== activePdfRenderToken) return;
          if (Math.abs(viewportEl.clientWidth - lastWidth) > 16) {
            lastWidth = viewportEl.clientWidth;
            buildPages();
          }
        }, 200);
      };
      window.addEventListener("resize", onResize);

      buildPages();
    } catch {
      if (token !== activePdfRenderToken) return;
      stage.innerHTML = `
        <div class="preview-fallback">
          <div class="big-ic">📄</div>
          <h4>${fileName}</h4>
          <p class="mono">PDF · ${formatBytes(att.file_size)}<br>Nhấn nút bên dưới để mở trực tiếp hoặc tải tài liệu về máy.</p>
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
            <a class="btn btn-primary" href="${escapeHtml(pdfUrl)}" target="_blank" rel="noopener noreferrer">
              ↗ Mở PDF trực tiếp
            </a>
            <a class="btn btn-ghost" href="${downloadUrl}" download="${fileName}" data-action="download-inline" data-doc-id="${doc.id}">
              ⬇️ Tải về
            </a>
          </div>
        </div>
      `;
    }
  }

  async function renderPreviewStage(doc) {
    cleanupActivePdf();
    const stage = $("#pvStage");
    const target = state.previewTarget;

    if (!target || target.type === "empty") {
      stage.innerHTML = `
        <div class="preview-fallback">
          <div class="big-ic">📄</div>
          <h4>${escapeHtml(doc.title)}</h4>
          <p>Mục tài liệu này hiện chưa có tệp hoặc liên kết đính kèm.</p>
        </div>
      `;
      return;
    }

    if (target.type === "url") {
      const parsed = parseExternalEmbed(doc.external_url);
      if (parsed && parsed.provider === "youtube") {
        const catLabel = `${doc.category_icon || "🎬"} ${doc.category_path || doc.category_name || "Video"}`;
        stage.innerHTML = `
          <div class="video-stage-wrap" id="videoStageWrap">
            <div class="video-facade" role="button" tabindex="0" aria-label="Phát video ${escapeHtml(doc.title)}">
              <span class="cat-badge">${escapeHtml(catLabel)}</span>
              <button type="button" class="video-play-circle" aria-label="Phát video">▶</button>
              <h4 class="video-facade-title">${escapeHtml(doc.title)}</h4>
              <span class="video-facade-sub">Nhấn ▶ để phát bài giảng 16:9</span>
            </div>
          </div>
        `;
        const wrap = $("#videoStageWrap");
        const startPlay = () => {
          wrap.innerHTML = `<iframe src="${escapeHtml(parsed.embedUrl)}" title="${escapeHtml(doc.title)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>`;
        };
        const facade = wrap.querySelector(".video-facade");
        facade.addEventListener("click", startPlay);
        facade.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            startPlay();
          }
        });
      } else if (parsed) {
        stage.innerHTML = `<iframe src="${escapeHtml(parsed.embedUrl)}" title="${escapeHtml(doc.title)}" allowfullscreen></iframe>`;
      } else {
        stage.innerHTML = `
          <div class="preview-fallback">
            <div class="big-ic">🔗</div>
            <h4>Liên kết tài liệu bên ngoài</h4>
            <p>${escapeHtml(doc.external_url)}</p>
            <a class="btn btn-primary" href="${escapeHtml(doc.external_url)}" target="_blank" rel="noopener noreferrer">
              Mở liên kết trong tab mới ↗
            </a>
          </div>
        `;
      }
      return;
    }

    const att = doc.attachments.find((a) => a.id === target.id);
    if (!att) return;

    if (att.file_kind === "pdf") {
      if (shouldUseInlinePdfJs()) {
        await renderPdfJsViewer(stage, att, doc);
      } else {
        stage.innerHTML = `<iframe src="${att.preview_url}" title="${escapeHtml(att.original_name)}"></iframe>`;
      }
      return;
    }
    if (att.can_inline_preview && att.file_kind === "image") {
      stage.innerHTML = `<img src="${att.preview_url}" alt="${escapeHtml(att.original_name)}">`;
      return;
    }
    if (att.can_inline_preview && att.file_kind === "video") {
      stage.innerHTML = `<video controls playsinline src="${att.preview_url}"></video>`;
      return;
    }
    if (att.can_inline_preview && att.file_kind === "audio") {
      stage.innerHTML = `
        <div class="preview-fallback">
          <div class="big-ic">🎵</div>
          <h4>${escapeHtml(att.original_name)}</h4>
          <audio controls style="width:100%;margin-bottom:14px;" src="${att.preview_url}"></audio>
          <div><a class="btn btn-primary" href="${att.download_url}" download="${escapeHtml(att.original_name)}">⬇️ Tải về (${formatBytes(att.file_size)})</a></div>
        </div>
      `;
      return;
    }
    if (att.can_text_preview) {
      stage.innerHTML = `<div class="preview-fallback"><p>Đang tải nội dung văn bản...</p></div>`;
      try {
        let content = "";
        let truncated = false;
        if (IS_STATIC) {
          const resp = await fetch(att.text_url);
          if (!resp.ok) throw new Error("Không thể tải tệp xem trước.");
          const rawText = await resp.text();
          const maxChars = 256 * 1024;
          truncated = rawText.length > maxChars;
          content = rawText.slice(0, maxChars);
        } else {
          const res = await apiFetch(att.text_url);
          content = res.content;
          truncated = Boolean(res.truncated);
        }
        const pre = document.createElement("pre");
        pre.className = "preview-code";
        pre.textContent = content + (truncated ? "\n\n... [Đã rút gọn bản xem trước ở 256 KB — hãy tải về để xem đầy đủ]" : "");
        stage.innerHTML = "";
        stage.appendChild(pre);
      } catch (err) {
        stage.innerHTML = `<div class="preview-fallback"><p>${escapeHtml(err.message)}</p></div>`;
      }
      return;
    }

    stage.innerHTML = `
      <div class="preview-fallback">
        <div class="big-ic">${KIND_ICONS[att.file_kind] || "📎"}</div>
        <h4>${escapeHtml(att.original_name)}</h4>
        <p class="mono">${escapeHtml(KIND_LABELS[att.file_kind] || "Tệp")} · ${formatBytes(att.file_size)}<br>Định dạng này cần tải xuống để mở bằng ứng dụng tương ứng.</p>
        <a class="btn btn-primary" href="${att.download_url}" download="${escapeHtml(att.original_name)}" data-action="download-inline" data-doc-id="${doc.id}">
          ⬇️ Tải tài liệu ngay
        </a>
      </div>
    `;
  }

  function closePreviewModal() {
    cleanupActivePdf();
    $("#previewModal").classList.remove("active");
    $("#pvStage").innerHTML = "";
    state.previewDoc = null;
    state.previewTarget = null;
  }

  // ---- UPLOAD / EDIT DOCUMENT MODAL ----
  function openDocModal(doc = null, presetCategoryId = null) {
    if (!state.isAdmin) {
      state.pendingAdminAction = () => openDocModal(doc, presetCategoryId);
      openPinModal();
      return;
    }
    state.editingDoc = doc;
    state.queuedFiles = [];
    $("#docForm").reset();
    $("#uploadProgressWrap").hidden = true;
    $("#uploadProgressBar").style.width = "0%";
    $("#saveDocBtn").disabled = false;

    populateCategorySelect();

    if (doc) {
      $("#docModalTitle").textContent = "✏️ Chỉnh sửa & Thêm tệp tài liệu";
      $("#docIdInput").value = doc.id;
      $("#docTitleInput").value = doc.title;
      $("#docCategorySelect").value = String(doc.category_id);
      $("#docBadgeInput").value = doc.badge_label || "Tài liệu";
      $("#docBadgeColorSelect").value = doc.badge_color || "green";
      $("#docDescInput").value = doc.description || "";
      $("#docTagsInput").value = (doc.tags || []).join(", ");
      $("#docUrlInput").value = doc.external_url || "";
      $("#docPinnedCheck").checked = Boolean(doc.is_pinned);
      $("#docDraftCheck").checked = Boolean(doc.is_draft);
      renderExistingAttachments();
    } else {
      $("#docModalTitle").textContent = "📤 Tải tài liệu mới lên kho";
      $("#docIdInput").value = "";
      $("#docBadgeInput").value = "Tài liệu";
      $("#docBadgeColorSelect").value = "green";
      const targetCatId =
        presetCategoryId || (state.nav === "category" && state.activeCategoryId ? state.activeCategoryId : null);
      if (targetCatId) {
        $("#docCategorySelect").value = String(targetCatId);
      }
      $("#existingFilesList").innerHTML = "";
    }
    renderQueuedFiles();
    $("#docModal").classList.add("active");
  }

  function closeDocModal() {
    $("#docModal").classList.remove("active");
    state.queuedFiles = [];
    state.editingDoc = null;
  }

  function queueNewFiles(fileList) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    state.queuedFiles.push(...incoming);
    if (!$("#docTitleInput").value.trim() && incoming[0]) {
      const stem = incoming[0].name.replace(/\.[^/.]+$/, "");
      $("#docTitleInput").value = stem;
    }
    renderQueuedFiles();
  }

  function renderQueuedFiles() {
    const list = $("#queuedFilesList");
    list.innerHTML = state.queuedFiles
      .map(
        (file, idx) => `
          <div class="queued-item">
            <span>🆕</span>
            <span class="queued-item-name">${escapeHtml(file.name)}</span>
            <span class="mono" style="color:var(--text-soft);">${formatBytes(file.size)}</span>
            <button type="button" class="icon-btn" data-remove-queued="${idx}" style="width:26px;height:26px;font-size:12px;">✕</button>
          </div>
        `
      )
      .join("");
  }

  function renderExistingAttachments() {
    const host = $("#existingFilesList");
    const doc = state.editingDoc;
    if (!doc || !doc.attachments.length) {
      host.innerHTML = "";
      return;
    }
    host.innerHTML = doc.attachments
      .map(
        (att) => `
          <div class="queued-item">
            <span>${KIND_ICONS[att.file_kind] || "📎"}</span>
            <span class="queued-item-name">${escapeHtml(att.original_name)}</span>
            <span class="mono" style="color:var(--text-soft);">${formatBytes(att.file_size)}</span>
            <button type="button" class="icon-btn" data-delete-existing-file="${att.id}" style="width:26px;height:26px;font-size:12px;" title="Xóa tệp này">🗑️</button>
          </div>
        `
      )
      .join("");
  }

  function xhrUploadForm(url, formData) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url, true);
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          const pct = Math.round((ev.loaded / ev.total) * 100);
          $("#uploadProgressWrap").hidden = false;
          $("#uploadProgressBar").style.width = `${pct}%`;
          $("#uploadProgressText").textContent = `${pct}%`;
        }
      };
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText || "{}");
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(data);
          } else {
            reject(new Error(data.error || `Upload lỗi (${xhr.status})`));
          }
        } catch {
          reject(new Error(`Upload lỗi (${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error("Mất kết nối trong quá trình tải lên."));
      xhr.send(formData);
    });
  }

  async function handleDocSubmit(e) {
    e.preventDefault();
    const saveBtn = $("#saveDocBtn");
    saveBtn.disabled = true;

    try {
      const docId = $("#docIdInput").value;
      const payload = {
        title: $("#docTitleInput").value.trim(),
        category_id: Number($("#docCategorySelect").value),
        badge_label: $("#docBadgeInput").value.trim() || "Tài liệu",
        badge_color: $("#docBadgeColorSelect").value,
        description: $("#docDescInput").value.trim(),
        tags: $("#docTagsInput").value.trim(),
        external_url: $("#docUrlInput").value.trim(),
        is_pinned: $("#docPinnedCheck").checked,
        is_draft: $("#docDraftCheck").checked,
      };

      if (!docId) {
        const fd = new FormData();
        Object.entries(payload).forEach(([k, v]) => fd.append(k, String(v)));
        state.queuedFiles.forEach((f) => fd.append("files", f));
        await xhrUploadForm("/api/documents", fd);
        showToast("Đã tải lên tài liệu mới thành công!");
      } else {
        await apiFetch(`/api/documents/${docId}`, { method: "PUT", body: payload });
        if (state.queuedFiles.length) {
          const fd = new FormData();
          state.queuedFiles.forEach((f) => fd.append("files", f));
          await xhrUploadForm(`/api/documents/${docId}/files`, fd);
        }
        showToast("Đã cập nhật tài liệu thành công!");
      }

      closeDocModal();
      await reloadWorkspace();
      if (state.previewDoc && docId && Number(docId) === state.previewDoc.id) {
        openPreviewModal(Number(docId));
      }
    } catch (err) {
      showToast(err.message, true);
    } finally {
      saveBtn.disabled = false;
    }
  }

  // ---- CATEGORY MODAL ----
  function openCategoryModal(cat = null, presetParentId = null) {
    if (!state.isAdmin) {
      state.pendingAdminAction = () => openCategoryModal(cat, presetParentId);
      openPinModal();
      return;
    }
    $("#catForm").reset();
    populateParentCategorySelect(cat ? cat.id : null);
    const parentSel = $("#catParentSelect");

    if (cat) {
      $("#catModalTitle").textContent = cat.parent_id ? "✏️ Chỉnh sửa thư mục nhánh" : "✏️ Chỉnh sửa thư mục";
      $("#catIdInput").value = cat.id;
      $("#catIconInput").value = cat.icon || "📁";
      $("#catNameInput").value = cat.name;
      $("#catDescInput").value = cat.description || "";
      parentSel.value = cat.parent_id ? String(cat.parent_id) : "";
      parentSel.disabled = Boolean(cat.children_count && cat.children_count > 0);
    } else {
      const isBranch = Boolean(presetParentId);
      $("#catModalTitle").textContent = isBranch ? "🌿 Tạo thư mục nhánh mới" : "📁 Tạo thư mục mới";
      $("#catIdInput").value = "";
      $("#catIconInput").value = isBranch ? "🎯" : "📁";
      parentSel.value = presetParentId ? String(presetParentId) : "";
      parentSel.disabled = false;
    }
    syncEmojiPicker($("#catIconInput").value);
    $("#catModal").classList.add("active");
    setTimeout(() => $("#catNameInput").focus(), 40);
  }

  function syncEmojiPicker(icon) {
    $$("#emojiPicker .emoji-btn").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-emoji") === icon);
    });
  }

  async function handleCatSubmit(e) {
    e.preventDefault();
    const id = $("#catIdInput").value;
    const rawParent = $("#catParentSelect").value;
    const payload = {
      icon: $("#catIconInput").value.trim() || "📁",
      name: $("#catNameInput").value.trim(),
      description: $("#catDescInput").value.trim(),
      parent_id: rawParent ? Number(rawParent) : null,
    };
    try {
      if (id) {
        await apiFetch(`/api/categories/${id}`, { method: "PUT", body: payload });
        showToast("Đã cập nhật thư mục.");
      } else {
        const created = await apiFetch("/api/categories", { method: "POST", body: payload });
        state.nav = "category";
        state.activeCategoryId = created.id;
        state.onlyDirectInParent = false;
        showToast(`Đã tạo thư mục "${created.name}".`);
      }
      $("#catModal").classList.remove("active");
      await reloadWorkspace();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  // ---- ADMIN AUTH & SETTINGS ----
  function openPinModal() {
    $("#pinForm").reset();
    $("#pinModal").classList.add("active");
    setTimeout(() => $("#pinInput").focus(), 50);
  }

  async function handlePinSubmit(e) {
    e.preventDefault();
    try {
      await apiFetch("/api/auth/login", {
        method: "POST",
        body: { pin: $("#pinInput").value },
      });
      $("#pinModal").classList.remove("active");
      await Promise.all([refreshAuth(), refreshSettings()]);
      await reloadWorkspace();
      showToast("Đã bật chế độ Quản trị (Admin).");
      if (typeof state.pendingAdminAction === "function") {
        const fn = state.pendingAdminAction;
        state.pendingAdminAction = null;
        fn();
      }
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function logoutAdmin() {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
      await refreshAuth();
      await reloadWorkspace();
      showToast("Đã chuyển về chế độ Người xem.");
    } catch (err) {
      showToast(err.message, true);
    }
  }

  function openSettingsModal() {
    const s = state.settings;
    $("#setSiteName").value = s.site_name || "";
    $("#setSiteSubtitle").value = s.site_subtitle || "";
    $("#setHeroEyebrow").value = s.hero_eyebrow || "";
    $("#setHeroTitle").value = s.hero_title || "";
    $("#setHeroDesc").value = s.hero_desc || "";
    $("#setTicker").value = s.ticker_text || "";
    $("#setCountdownTitle").value = s.countdown_title || "";
    $("#setCountdownSub").value = s.countdown_subtitle || "";
    $("#setCountdownNote").value = s.countdown_note || "";
    const targetRaw = String(s.countdown_target || "2027-06-11T07:30:00+07:00");
    $("#setCountdownTarget").value = targetRaw.slice(0, 16);
    $("#setContactAuthor").value = s.contact_author || "";
    $("#setContactPhone").value = s.contact_phone || "";
    $("#setContactEmail").value = s.contact_email || "";
    $("#setContactFacebook").value = s.contact_facebook || "";
    $("#setContactGithub").value = s.contact_github || "";
    $("#setContactInstagram").value = s.contact_instagram || "";
    $("#setContactTiktok").value = s.contact_tiktok || "";
    syncR2FormFromSettings();
    $("#changePinForm").reset();
    switchSettingsTab("appearance");
    $("#settingsModal").classList.add("active");
    refreshSettings()
      .then(() => {
        if ($("#settingsModal").classList.contains("active")) {
          syncR2FormFromSettings();
        }
      })
      .catch(() => {});
  }

  function syncR2FormFromSettings() {
    const s = state.settings || {};
    $("#r2EnabledCheck").checked = s.r2_enabled === "1";
    $("#r2AccountIdInput").value = s.r2_account_id || "";
    $("#r2BucketInput").value = s.r2_bucket || "";
    $("#r2PublicDomainInput").value = s.r2_public_domain || "";
    $("#r2AccessKeyInput").value = "";
    $("#r2SecretKeyInput").value = "";
    const hasKeys = Boolean(s.r2_has_keys);
    $("#r2AccessKeyInput").placeholder = hasKeys
      ? "Đã lưu (để trống nếu giữ nguyên)"
      : "Nhập Access Key ID...";
    $("#r2SecretKeyInput").placeholder = hasKeys
      ? "Đã lưu (để trống nếu giữ nguyên)"
      : "Nhập Secret Access Key...";
    $("#ghRepoUrlInput").value = s.github_repo_url || "";
    $("#ghTokenInput").value = "";
    $("#ghTokenInput").placeholder = s.github_has_token
      ? "Đã lưu Token (để trống nếu giữ nguyên)"
      : "Dán Fine-grained Token (Contents: Read & write)...";

    const banner = $("#r2StatusBanner");
    const title = $("#r2StatusTitle");
    const desc = $("#r2StatusDesc");
    const localCount = Number(s.local_file_count || 0);
    const migrateBtn = $("#migrateR2Btn");
    migrateBtn.textContent =
      localCount > 0 ? `🚀 Đẩy ${localCount} tệp cũ lên R2` : "🚀 Đẩy tệp cũ lên R2";
    migrateBtn.disabled = !s.r2_configured || localCount === 0;

    banner.classList.remove("is-active", "is-warn");
    if (s.r2_active) {
      banner.classList.add("is-active");
      title.textContent = `☁️ Đang hoạt động với Cloudflare R2 (${s.r2_bucket || ""})`;
      desc.textContent =
        localCount > 0
          ? `Tệp tải lên mới sẽ lưu thẳng lên Cloudflare R2. Hiện còn ${localCount} tệp nằm trên ổ cứng máy chủ — bấm "Đẩy tệp cũ lên R2" để chuyển hết.`
          : "Mọi tệp tải lên mới và cũ đều đang nằm trên Cloudflare R2, tải trực tiếp với 0đ băng thông.";
    } else if (!s.r2_boto3_installed) {
      banner.classList.add("is-warn");
      title.textContent = "⚠️ Máy chủ chưa có thư viện boto3";
      desc.textContent = "Chạy pip install boto3 trên máy chủ để bật tích hợp Cloudflare R2.";
    } else if (s.r2_configured) {
      banner.classList.add("is-warn");
      title.textContent = "⏸️ Đã lưu cấu hình R2 nhưng đang tạm tắt";
      desc.textContent = `Tích chọn "Bật lưu trữ tệp tải lên lên Cloudflare R2" rồi bấm Lưu để mọi file mới đẩy thẳng lên R2 (còn ${localCount} tệp cục bộ).`;
    } else {
      title.textContent = "💾 Đang lưu trữ trên ổ cứng máy chủ (Local)";
      desc.textContent =
        "Miễn phí 10 GB đầu trên Cloudflare R2; gói ~40 GB chỉ khoảng ~11.000đ/tháng (~0.45 USD) và miễn phí 100% băng thông tải cho cả nhóm.";
    }
  }

  function collectR2Payload() {
    return {
      r2_enabled: $("#r2EnabledCheck").checked ? "1" : "0",
      r2_account_id: $("#r2AccountIdInput").value.trim(),
      r2_bucket: $("#r2BucketInput").value.trim(),
      r2_access_key_id: $("#r2AccessKeyInput").value.trim(),
      r2_secret_access_key: $("#r2SecretKeyInput").value.trim(),
      r2_public_domain: $("#r2PublicDomainInput").value.trim(),
    };
  }

  async function handleR2Submit(e) {
    e.preventDefault();
    try {
      state.settings = await apiFetch("/api/settings/r2", {
        method: "PUT",
        body: collectR2Payload(),
      });
      applySettingsToUI();
      syncR2FormFromSettings();
      await refreshActivity();
      showToast("Đã lưu cấu hình Cloudflare R2!");
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function handleTestR2() {
    const btn = $("#testR2Btn");
    const prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Đang kiểm tra...";
    try {
      const res = await apiFetch("/api/settings/r2/test", {
        method: "POST",
        body: collectR2Payload(),
      });
      showToast(`Kết nối thành công tới bucket "${res.bucket}"!`);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  }

  async function handleMigrateR2() {
    const btn = $("#migrateR2Btn");
    const prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Đang chuyển tệp lên R2...";
    try {
      const res = await apiFetch("/api/settings/r2/migrate", {
        method: "POST",
        body: {},
      });
      await refreshSettings();
      syncR2FormFromSettings();
      await reloadWorkspace();
      showToast(
        `Đã đẩy ${res.migrated} tệp lên Cloudflare R2 (còn ${res.remaining_local} tệp cục bộ).`
      );
    } catch (err) {
      showToast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
      syncR2FormFromSettings();
    }
  }

  async function handleExportGithubPages(shouldPush = false) {
    const btnExport = $("#exportGithubPagesBtn");
    const btnPush = $("#exportAndPushGithubBtn");
    const activeBtn = shouldPush ? btnPush : btnExport;
    const box = $("#exportGithubResult");
    const prev = activeBtn.textContent;
    btnExport.disabled = true;
    btnPush.disabled = true;
    activeBtn.textContent = shouldPush ? "Đang xuất & đẩy lên GitHub..." : "Đang đóng gói...";
    try {
      const res = await apiFetch("/api/export/github-pages", {
        method: "POST",
        body: {
          push: shouldPush,
          github_repo_url: $("#ghRepoUrlInput").value.trim(),
          github_token: $("#ghTokenInput").value.trim(),
        },
      });
      await refreshSettings();
      syncR2FormFromSettings();
      box.hidden = false;
      const pushLines = [];
      if (shouldPush) {
        if (res.push_ok) {
          pushLines.push(
            `<div style="margin-top:6px;color:#86efac;">🚀 Đã đẩy thẳng lên GitHub thành công (${escapeHtml(res.push_info?.commit || "ok")})! Đợi ~1 phút để web tự cập nhật.</div>`
          );
        } else {
          pushLines.push(
            `<div style="margin-top:6px;color:#fbbf24;">⚠️ Chưa đẩy lên GitHub: ${escapeHtml(res.push_error || "Lỗi không xác định")}</div>`
          );
        }
      }
      const warningsHtml =
        res.warnings && res.warnings.length
          ? `<div style="margin-top:6px;color:#fbbf24;">⚠️ ${res.warnings.map((w) => escapeHtml(w)).join("<br>⚠️ ")}</div>`
          : `<div style="margin-top:4px;color:#86efac;">✅ Đạt chuẩn GitHub Pages (${res.total_files} tệp, ${res.total_mb} MB &lt; 1 GB)!</div>`;
      const hasWarn = Boolean((res.warnings && res.warnings.length) || (shouldPush && !res.push_ok));
      box.classList.toggle("has-warn", hasWarn);
      box.innerHTML = `
        <strong>Đã xuất xong tại:</strong> <code style="word-break:break-all;">${escapeHtml(res.output_dir)}</code><br>
        <span class="mono">${res.docs_count} bài · ${res.total_files} tệp · ${res.total_mb} MB (tệp lớn nhất: ${res.max_single_mb} MB)</span>
        ${warningsHtml}
        ${pushLines.join("")}
      `;
      await refreshActivity();
      if (shouldPush && res.push_ok) {
        showToast("Đã xuất & đẩy thẳng lên GitHub Pages thành công!");
      } else if (shouldPush && !res.push_ok) {
        showToast(res.push_error || "Đã xuất thư mục nhưng chưa đẩy lên được GitHub.", true);
      } else {
        showToast(`Đã xuất ${res.total_files} tệp (${res.total_mb} MB) cho GitHub Pages!`);
      }
    } catch (err) {
      showToast(err.message, true);
    } finally {
      btnExport.disabled = false;
      btnPush.disabled = false;
      activeBtn.textContent = prev;
    }
  }

  function switchSettingsTab(tab) {
    $$("#settingsTabs .lb-tab").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-tab") === tab);
    });
    $("#settingsForm").hidden = tab !== "appearance";
    $("#brandingPanel").hidden = tab !== "branding";
    $("#contactForm").hidden = tab !== "contact";
    $("#storageForm").hidden = tab !== "storage";
    $("#changePinForm").hidden = tab !== "security";
  }

  async function uploadBrandingImage(kind, file) {
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    try {
      state.settings = await apiFetch(`/api/settings/branding/${kind}`, {
        method: "POST",
        body: fd,
      });
      applySettingsToUI();
      await refreshActivity();
      showToast(kind === "logo" ? "Đã cập nhật logo website!" : "Đã cập nhật ảnh bìa website!");
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function resetBrandingImage(kind) {
    try {
      state.settings = await apiFetch(`/api/settings/branding/${kind}`, {
        method: "DELETE",
      });
      applySettingsToUI();
      await refreshActivity();
      showToast(kind === "logo" ? "Đã khôi phục logo mặc định." : "Đã khôi phục ảnh bìa mặc định.");
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function handleSettingsSubmit(e) {
    e.preventDefault();
    try {
      state.settings = await apiFetch("/api/settings", {
        method: "PUT",
        body: {
          site_name: $("#setSiteName").value.trim(),
          site_subtitle: $("#setSiteSubtitle").value.trim(),
          hero_eyebrow: $("#setHeroEyebrow").value.trim(),
          hero_title: $("#setHeroTitle").value.trim(),
          hero_desc: $("#setHeroDesc").value.trim(),
          ticker_text: $("#setTicker").value.trim(),
          countdown_title: $("#setCountdownTitle").value.trim(),
          countdown_subtitle: $("#setCountdownSub").value.trim(),
          countdown_note: $("#setCountdownNote").value.trim(),
          countdown_target: $("#setCountdownTarget").value.trim(),
        },
      });
      applySettingsToUI();
      $("#settingsModal").classList.remove("active");
      showToast("Đã lưu cấu hình website.");
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function handleContactSubmit(e) {
    e.preventDefault();
    try {
      state.settings = await apiFetch("/api/settings", {
        method: "PUT",
        body: {
          contact_author: $("#setContactAuthor").value.trim(),
          contact_phone: $("#setContactPhone").value.trim(),
          contact_email: $("#setContactEmail").value.trim(),
          contact_facebook: $("#setContactFacebook").value.trim(),
          contact_github: $("#setContactGithub").value.trim(),
          contact_instagram: $("#setContactInstagram").value.trim(),
          contact_tiktok: $("#setContactTiktok").value.trim(),
        },
      });
      applySettingsToUI();
      $("#settingsModal").classList.remove("active");
      showToast("Đã lưu thông tin liên hệ!");
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function handleChangePinSubmit(e) {
    e.preventDefault();
    const newPin = $("#newPinInput").value.trim();
    const confirmPin = $("#confirmPinInput").value.trim();
    if (newPin !== confirmPin) {
      showToast("Mã PIN nhập lại không khớp.", true);
      return;
    }
    try {
      await apiFetch("/api/auth/change-pin", {
        method: "POST",
        body: {
          current_pin: $("#curPinInput").value.trim(),
          new_pin: newPin,
        },
      });
      $("#changePinForm").reset();
      $("#settingsModal").classList.remove("active");
      showToast("Đã đổi mã PIN Admin thành công!");
    } catch (err) {
      showToast(err.message, true);
    }
  }

  // ---- CONFIRM DIALOG ----
  function openConfirm({ title, message, moveCategories = null, onConfirm }) {
    $("#confirmTitle").textContent = title;
    $("#confirmMessage").textContent = message;
    const moveWrap = $("#moveCategoryWrap");
    const moveSel = $("#moveCategorySelect");
    if (moveCategories && moveCategories.length) {
      moveWrap.hidden = false;
      moveSel.innerHTML =
        `<option value="">🗑️ Xóa luôn tất cả tài liệu bên trong</option>` +
        moveCategories
          .map((c) => `<option value="${c.id}">📂 Chuyển sang: ${escapeHtml(c.icon)} ${escapeHtml(c.name)}</option>`)
          .join("");
    } else {
      moveWrap.hidden = true;
      moveSel.innerHTML = "";
    }
    state.confirmCallback = onConfirm;
    $("#confirmModal").classList.add("active");
  }

  function closeConfirmModal() {
    $("#confirmModal").classList.remove("active");
    state.confirmCallback = null;
  }

  // ---- ACTIONS ----
  function toggleFavorite(docId) {
    if (state.favorites.has(docId)) {
      state.favorites.delete(docId);
    } else {
      state.favorites.add(docId);
    }
    saveIdSet(STORAGE_FAVS, state.favorites);
    renderAll();
    if (state.previewDoc && state.previewDoc.id === docId) {
      renderPreviewModalContent(state.previewDoc, false);
    }
  }

  function toggleDone(docId) {
    if (state.doneDocs.has(docId)) {
      state.doneDocs.delete(docId);
    } else {
      state.doneDocs.add(docId);
    }
    saveIdSet(STORAGE_DONE, state.doneDocs);
    renderAll();
    if (state.previewDoc && state.previewDoc.id === docId) {
      renderPreviewModalContent(state.previewDoc, false);
    }
  }

  function confirmDeleteDocument(doc) {
    openConfirm({
      title: "Xóa tài liệu",
      message: `Bạn có chắc muốn xóa "${doc.title}" cùng toàn bộ tệp đính kèm không? Thao tác này không thể hoàn tác.`,
      onConfirm: async () => {
        await apiFetch(`/api/documents/${doc.id}`, { method: "DELETE" });
        closeConfirmModal();
        closePreviewModal();
        showToast("Đã xóa tài liệu.");
        await reloadWorkspace();
      },
    });
  }

  function confirmDeleteCategory(cat) {
    const childIds = new Set(getChildCategories(cat.id).map((c) => c.id));
    const others = state.categories.filter((c) => c.id !== cat.id && !childIds.has(c.id));
    const branchWarn =
      cat.children_count > 0 ? ` và ${cat.children_count} thư mục nhánh bên trong` : "";
    openConfirm({
      title: "Xóa thư mục",
      message: `Thư mục "${cat.name}" đang có ${cat.doc_count} tài liệu${branchWarn}.`,
      moveCategories: cat.doc_count > 0 ? others : null,
      onConfirm: async () => {
        const moveTo = $("#moveCategorySelect").value;
        const qs = moveTo ? `?move_to=${encodeURIComponent(moveTo)}` : "";
        await apiFetch(`/api/categories/${cat.id}${qs}`, { method: "DELETE" });
        closeConfirmModal();
        if (cat.parent_id) {
          state.nav = "category";
          state.activeCategoryId = cat.parent_id;
        } else {
          state.nav = "all";
          state.activeCategoryId = null;
        }
        state.parentViewMode = "folders";
        showToast(`Đã xóa thư mục "${cat.name}".`);
        await reloadWorkspace();
      },
    });
  }

  // ---- EVENT BINDINGS ----
  function bindEvents() {
    // Sidebar drawer (mobile)
    const closeDrawer = () => {
      $("#sidebar").classList.remove("open");
      $("#sidebarBackdrop").classList.remove("active");
    };
    $("#openSidebarBtn").addEventListener("click", () => {
      $("#sidebar").classList.add("open");
      $("#sidebarBackdrop").classList.add("active");
    });
    $("#closeSidebarBtn").addEventListener("click", closeDrawer);
    $("#sidebarBackdrop").addEventListener("click", closeDrawer);

    // Sidebar navigation (delegated for dynamic categories + collapse + add branch button)
    $("#sidebar").addEventListener("click", (e) => {
      const toggleBtn = e.target.closest("[data-toggle-parent]");
      if (toggleBtn) {
        e.stopPropagation();
        const pid = Number(toggleBtn.getAttribute("data-toggle-parent"));
        if (state.collapsedParents.has(pid)) state.collapsedParents.delete(pid);
        else state.collapsedParents.add(pid);
        renderSidebarCategories();
        return;
      }
      const addBranchBtn = e.target.closest("[data-add-branch-parent]");
      if (addBranchBtn) {
        e.stopPropagation();
        const parentId = Number(addBranchBtn.getAttribute("data-add-branch-parent"));
        closeDrawer();
        openCategoryModal(null, parentId);
        return;
      }
      const item = e.target.closest(".nav-item[data-nav]");
      if (!item) return;
      state.nav = item.getAttribute("data-nav");
      state.activeCategoryId =
        state.nav === "category" ? Number(item.getAttribute("data-cat-id")) : null;
      state.parentViewMode = "folders";
      closeDrawer();
      renderAll();
    });

    // Folder cards & Home jump links (delegated across Home + Subfolders grid)
    document.addEventListener("click", (e) => {
      const addCard = e.target.closest("[data-add-branch-card]");
      if (addCard) {
        openCategoryModal(null, Number(addCard.getAttribute("data-add-branch-card")));
        return;
      }
      const upCatBtn = e.target.closest("[data-upload-cat-id]");
      if (upCatBtn) {
        e.stopPropagation();
        openDocModal(null, Number(upCatBtn.getAttribute("data-upload-cat-id")));
        return;
      }
      const editCatBtn = e.target.closest("[data-edit-cat-id]");
      if (editCatBtn) {
        e.stopPropagation();
        const cat = state.categories.find(
          (c) => c.id === Number(editCatBtn.getAttribute("data-edit-cat-id"))
        );
        if (cat) openCategoryModal(cat);
        return;
      }
      const openCatCard = e.target.closest(".folder-card[data-open-cat]");
      if (openCatCard) {
        state.nav = "category";
        state.activeCategoryId = Number(openCatCard.getAttribute("data-open-cat"));
        state.parentViewMode = "folders";
        renderAll();
      }
    });

    $("#homeSections").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-jump-nav]");
      if (!btn) return;
      state.nav = btn.getAttribute("data-jump-nav");
      const catId = btn.getAttribute("data-jump-cat");
      state.activeCategoryId = catId ? Number(catId) : null;
      state.parentViewMode = "folders";
      renderAll();
    });

    // Search
    let searchTimer = null;
    $("#searchInput").addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      $("#searchClearBtn").hidden = !state.searchQuery;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        if (state.searchQuery.trim() && state.nav === "home") {
          state.nav = "all";
        }
        renderAll();
      }, 150);
    });
    $("#searchClearBtn").addEventListener("click", () => {
      $("#searchInput").value = "";
      state.searchQuery = "";
      $("#searchClearBtn").hidden = true;
      renderAll();
    });

    // Kind filter chips
    document.addEventListener("click", (e) => {
      const chip = e.target.closest(".kind-chip[data-kind]");
      if (!chip) return;
      state.kindFilter = chip.getAttribute("data-kind");
      renderAll();
    });

    // Sort & View toggle
    $("#sortSelect").addEventListener("change", async (e) => {
      state.sortBy = e.target.value;
      await refreshDocuments();
      renderAll();
    });

    $$(".view-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $$(".view-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.viewMode = btn.getAttribute("data-view");
        renderCatalogPage();
      });
    });

    // Delegated card & table actions
    document.addEventListener("click", (e) => {
      const actionEl = e.target.closest("[data-action]");
      if (actionEl) {
        const action = actionEl.getAttribute("data-action");
        const docId = Number(actionEl.getAttribute("data-doc-id"));
        const doc = state.documents.find((d) => d.id === docId);

        if (action === "fav") {
          e.stopPropagation();
          toggleFavorite(docId);
          return;
        }
        if (action === "preview" && doc) {
          e.stopPropagation();
          state.previewTarget = null;
          openPreviewModal(docId);
          return;
        }
        if (action === "edit" && doc) {
          e.stopPropagation();
          openDocModal(doc);
          return;
        }
        if (action === "download-zip-static" && doc) {
          e.preventDefault();
          e.stopPropagation();
          downloadStaticDocumentZip(doc);
          return;
        }
        if (action === "download" || action === "download-inline") {
          e.stopPropagation();
          if (IS_STATIC) return;
          setTimeout(() => {
            refreshDocuments().then(() => {
              refreshStats();
              renderAll();
              if (state.previewDoc && state.previewDoc.id === docId) {
                const updated = state.documents.find((d) => d.id === docId);
                if (updated) {
                  state.previewDoc = updated;
                  renderPreviewModalContent(updated, false);
                }
              }
            });
          }, 800);
          return;
        }
      }

      // Clicking card body opens preview
      const card = e.target.closest(".card[data-doc-id]");
      if (card && !e.target.closest("a, button")) {
        const docId = Number(card.getAttribute("data-doc-id"));
        state.previewTarget = null;
        openPreviewModal(docId);
      }
    });

    // Topbar & Hero triggers
    $("#heroExploreBtn").addEventListener("click", () => {
      state.nav = "all";
      renderAll();
    });
    $("#heroUploadBtn").addEventListener("click", () => openDocModal());
    $("#topUploadBtn").addEventListener("click", () => openDocModal());
    $("#catalogUploadBtn").addEventListener("click", () => openDocModal());
    $("#emptyUploadBtn").addEventListener("click", () => openDocModal());
    $("#emptyAddBranchBtn").addEventListener("click", () => {
      const cat = state.categories.find((c) => c.id === state.activeCategoryId);
      if (cat && !cat.parent_id) openCategoryModal(null, cat.id);
    });

    // Bell activity popover
    $("#bellBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      const pop = $("#activityPopover");
      pop.hidden = !pop.hidden;
      if (!pop.hidden) refreshActivity();
    });
    document.addEventListener("click", (e) => {
      const pop = $("#activityPopover");
      if (!pop.hidden && !e.target.closest(".bell-wrap")) {
        pop.hidden = true;
      }
    });

    // Admin login/logout triggers
    const handleAdminButton = () => {
      if (state.isAdmin) logoutAdmin();
      else {
        state.pendingAdminAction = null;
        openPinModal();
      }
    };
    $("#topAdminBtn").addEventListener("click", handleAdminButton);
    $("#sidebarAdminBtn").addEventListener("click", handleAdminButton);

    // Category & Branch buttons
    $("#newCategoryBtn").addEventListener("click", () => openCategoryModal());
    $("#addBranchBtn").addEventListener("click", () => {
      const cat = state.categories.find((c) => c.id === state.activeCategoryId);
      if (cat && !cat.parent_id) openCategoryModal(null, cat.id);
    });
    $("#editCategoryBtn").addEventListener("click", () => {
      const cat = state.categories.find((c) => c.id === state.activeCategoryId);
      if (cat) openCategoryModal(cat);
    });
    $("#deleteCategoryBtn").addEventListener("click", () => {
      const cat = state.categories.find((c) => c.id === state.activeCategoryId);
      if (cat) confirmDeleteCategory(cat);
    });

    $("#catalogBreadcrumb").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-jump-cat-id]");
      if (!btn) return;
      state.nav = "category";
      state.activeCategoryId = Number(btn.getAttribute("data-jump-cat-id"));
      state.parentViewMode = "folders";
      renderAll();
    });

    $("#branchBar").addEventListener("click", (e) => {
      const addBtn = e.target.closest("[data-add-branch-parent]");
      if (addBtn) {
        openCategoryModal(null, Number(addBtn.getAttribute("data-add-branch-parent")));
        return;
      }
      const backBtn = e.target.closest("[data-back-root]");
      if (backBtn) {
        state.nav = "category";
        state.activeCategoryId = Number(backBtn.getAttribute("data-back-root"));
        state.parentViewMode = "folders";
        renderAll();
        return;
      }
      const modeBtn = e.target.closest("[data-parent-view]");
      if (modeBtn) {
        state.nav = "category";
        state.activeCategoryId = Number(modeBtn.getAttribute("data-root-id"));
        state.parentViewMode = modeBtn.getAttribute("data-parent-view");
        renderAll();
        return;
      }
      const branchBtn = e.target.closest("[data-branch-id]");
      if (branchBtn) {
        state.nav = "category";
        state.activeCategoryId = Number(branchBtn.getAttribute("data-branch-id"));
        state.parentViewMode = "folders";
        renderAll();
      }
    });

    // Preview modal interactions
    $("#closePreviewBtn").addEventListener("click", closePreviewModal);
    $("#pvFavBtn").addEventListener("click", () => {
      if (state.previewDoc) toggleFavorite(state.previewDoc.id);
    });
    $("#pvDoneBtn").addEventListener("click", () => {
      if (state.previewDoc) toggleDone(state.previewDoc.id);
    });
    $("#pvEditBtn").addEventListener("click", () => {
      if (!state.previewDoc) return;
      const doc = state.previewDoc;
      closePreviewModal();
      openDocModal(doc);
    });
    $("#pvDeleteBtn").addEventListener("click", () => {
      if (state.previewDoc) confirmDeleteDocument(state.previewDoc);
    });
    $("#pvFileList").addEventListener("click", (e) => {
      if (e.target.closest("a")) return;
      const row = e.target.closest(".pv-file-row");
      if (!row || !state.previewDoc) return;
      const type = row.getAttribute("data-pv-type");
      if (type === "file") {
        state.previewTarget = { type: "file", id: Number(row.getAttribute("data-file-id")) };
      } else {
        state.previewTarget = { type: "url" };
      }
      renderPreviewModalContent(state.previewDoc);
    });

    // Upload / Edit Doc Modal & Dropzone
    const dropzone = $("#dropzone");
    const fileInput = $("#docFileInput");
    dropzone.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", (e) => {
      queueNewFiles(e.target.files);
      fileInput.value = "";
    });
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("dragover");
    });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("dragover");
      queueNewFiles(e.dataTransfer.files);
    });

    $("#queuedFilesList").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-remove-queued]");
      if (!btn) return;
      const idx = Number(btn.getAttribute("data-remove-queued"));
      state.queuedFiles.splice(idx, 1);
      renderQueuedFiles();
    });

    $("#existingFilesList").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-delete-existing-file]");
      if (!btn || !state.editingDoc) return;
      const fileId = Number(btn.getAttribute("data-delete-existing-file"));
      try {
        await apiFetch(`/api/files/${fileId}`, { method: "DELETE" });
        state.editingDoc.attachments = state.editingDoc.attachments.filter((a) => a.id !== fileId);
        renderExistingAttachments();
        await reloadWorkspace();
        showToast("Đã xóa tệp đính kèm.");
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $("#docForm").addEventListener("submit", handleDocSubmit);
    $("#closeDocModalBtn").addEventListener("click", closeDocModal);
    $("#cancelDocBtn").addEventListener("click", closeDocModal);

    // Category form
    $("#emojiPicker").addEventListener("click", (e) => {
      const btn = e.target.closest(".emoji-btn");
      if (!btn) return;
      const em = btn.getAttribute("data-emoji");
      $("#catIconInput").value = em;
      syncEmojiPicker(em);
    });
    $("#catIconInput").addEventListener("input", (e) => syncEmojiPicker(e.target.value));
    $("#catPresetChips").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-preset]");
      if (!chip) return;
      $("#catNameInput").value = chip.getAttribute("data-preset");
      $("#catNameInput").focus();
    });
    $("#catForm").addEventListener("submit", handleCatSubmit);
    $("#closeCatModalBtn").addEventListener("click", () => $("#catModal").classList.remove("active"));
    $("#cancelCatBtn").addEventListener("click", () => $("#catModal").classList.remove("active"));

    // PIN form
    $("#pinForm").addEventListener("submit", handlePinSubmit);
    $("#closePinModalBtn").addEventListener("click", () => $("#pinModal").classList.remove("active"));
    $("#cancelPinBtn").addEventListener("click", () => $("#pinModal").classList.remove("active"));

    // Settings & Branding modal
    $("#openSettingsBtn").addEventListener("click", openSettingsModal);
    $("#closeSettingsBtn").addEventListener("click", () => $("#settingsModal").classList.remove("active"));
    $$("#settingsTabs .lb-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchSettingsTab(btn.getAttribute("data-tab")));
    });
    $("#settingsForm").addEventListener("submit", handleSettingsSubmit);
    $("#contactForm").addEventListener("submit", handleContactSubmit);
    $("#storageForm").addEventListener("submit", handleR2Submit);
    $("#testR2Btn").addEventListener("click", handleTestR2);
    $("#migrateR2Btn").addEventListener("click", handleMigrateR2);
    $("#exportGithubPagesBtn").addEventListener("click", () => handleExportGithubPages(false));
    $("#exportAndPushGithubBtn").addEventListener("click", () => handleExportGithubPages(true));
    $("#changePinForm").addEventListener("submit", handleChangePinSubmit);

    $("#uploadLogoBtn").addEventListener("click", () => $("#logoFileInput").click());
    $("#logoFileInput").addEventListener("change", (e) => {
      const f = e.target.files[0];
      e.target.value = "";
      uploadBrandingImage("logo", f);
    });
    $("#resetLogoBtn").addEventListener("click", () => resetBrandingImage("logo"));

    $("#uploadCoverBtn").addEventListener("click", () => $("#coverFileInput").click());
    $("#coverFileInput").addEventListener("change", (e) => {
      const f = e.target.files[0];
      e.target.value = "";
      uploadBrandingImage("cover", f);
    });
    $("#resetCoverBtn").addEventListener("click", () => resetBrandingImage("cover"));

    const brandingControlIds = [
      "#logoSizeRange",
      "#logoZoomRange",
      "#logoPosXRange",
      "#logoPosYRange",
      "#coverFitSelect",
      "#heroHeightRange",
      "#coverZoomRange",
      "#coverPosXRange",
      "#coverPosYRange",
      "#coverOverlayRange",
    ];
    brandingControlIds.forEach((sel) => {
      const evName = sel === "#coverFitSelect" ? "change" : "input";
      $(sel).addEventListener(evName, () => applyBrandingVisuals(readBrandingInputs()));
    });

    const saveBrandingLayout = async (payload, toastMsg) => {
      try {
        state.settings = await apiFetch("/api/settings", {
          method: "PUT",
          body: payload,
        });
        applySettingsToUI();
        showToast(toastMsg);
      } catch (err) {
        showToast(err.message, true);
      }
    };

    $("#saveBrandingLayoutBtn").addEventListener("click", () => {
      saveBrandingLayout(readBrandingInputs(), "Đã lưu kích thước và vị trí logo / ảnh bìa!");
    });

    $("#resetLayoutBrandingBtn").addEventListener("click", () => {
      applyBrandingVisuals(BRANDING_DEFAULTS);
      saveBrandingLayout(BRANDING_DEFAULTS, "Đã đặt lại kích thước mặc định!");
    });

    // Confirm modal
    $("#closeConfirmBtn").addEventListener("click", closeConfirmModal);
    $("#cancelConfirmBtn").addEventListener("click", closeConfirmModal);
    $("#okConfirmBtn").addEventListener("click", async () => {
      if (typeof state.confirmCallback === "function") {
        try {
          await state.confirmCallback();
        } catch (err) {
          showToast(err.message, true);
        }
      }
    });

    // Backdrop click closes modals
    $$(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target !== backdrop) return;
        if (backdrop.id === "previewModal") closePreviewModal();
        else if (backdrop.id === "docModal") closeDocModal();
        else if (backdrop.id === "confirmModal") closeConfirmModal();
        else backdrop.classList.remove("active");
      });
    });

    // Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        $("#activityPopover").hidden = true;
        closePreviewModal();
        closeDocModal();
        closeConfirmModal();
        ["#catModal", "#pinModal", "#settingsModal"].forEach((id) =>
          $(id).classList.remove("active")
        );
      } else if (
        e.key === "/" &&
        !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName || "")
      ) {
        e.preventDefault();
        $("#searchInput").focus();
      }
    });
  }

  bindEvents();
  bootstrap();
})();
