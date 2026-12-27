const ICONS = {
  home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  scissors: '<circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8 20 20"/>',
  video: '<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  library: '<path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z"/><path d="m6.2 5.3 3.1 3.9"/><path d="m12.4 3.4 3.1 4"/><path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.09a2 2 0 0 1-1-1.74v-.51a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  'folder-open': '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5 5.5 5.5 0 0 0 9.5 20H13"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  maximize: '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  'arrow-up-right': '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  'panel-left-close': '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/>',
  'panel-left-open': '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  columns: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/>',
  smartphone: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>',
  volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  'mouse-pointer': '<path d="m4 4 7.07 17 2.51-7.39L21 11.07z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/>',
  'file-audio': '<path d="M17.5 22h.5a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M2 19a2 2 0 1 1 4 0v1a2 2 0 1 1-4 0v-4a6 6 0 0 1 12 0v4a2 2 0 1 1-4 0v-1a2 2 0 1 1 4 0"/>',
  crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>',
  square: '<rect x="4" y="4" width="16" height="16" rx="2"/>',
  circle: '<circle cx="12" cy="12" r="8"/>',
  pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  highlighter: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L13 4l9 8Z"/>',
  type: '<polyline points="4 7 4 4 20 4 20 7"/><line x1="9" x2="15" y1="20" y2="20"/><line x1="12" x2="12" y1="4" y2="20"/>',
  hash: '<line x1="4" x2="20" y1="9" y2="9"/><line x1="4" x2="20" y1="15" y2="15"/><line x1="10" x2="8" y1="3" y2="21"/><line x1="16" x2="14" y1="3" y2="21"/>',
  'shield-alert': '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  droplets: '<path d="M7 16.3c2.2 0 4-1.83 4-4.05 0-1.16-.57-2.26-1.71-3.19S7.29 6.75 7 5.3c-.29 1.45-1.14 2.84-2.29 3.76S3 11.1 3 12.25c0 2.22 1.8 4.05 4 4.05z"/><path d="M12.56 6.6A10.97 10.97 0 0 0 14 3.02c.5 2.5 2 4.9 4 6.5s3 3.5 3 5.5a6.98 6.98 0 0 1-11.91 4.97"/>',
};

function iconMarkup(name) {
  const content = ICONS[name] || '';
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${content}</svg>`;
}

function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((element) => {
    if (element.dataset.iconReady === 'true') return;
    element.innerHTML = iconMarkup(element.dataset.icon);
    element.dataset.iconReady = 'true';
  });
}

function fakeAppMarkup() {
  return `
    <span class="fake-app-inner">
      <span class="fake-rail">
        <span></span><span></span><span></span><span></span>
      </span>
      <span class="fake-main">
        <span class="fake-top">
          <span class="fake-search"></span>
          <span class="fake-avatar"></span>
        </span>
        <span class="fake-hero">
          <span class="fake-kicker"></span>
          <span class="fake-title"></span>
          <span class="fake-line"></span>
          <span class="fake-line short"></span>
          <span class="fake-cta"></span>
        </span>
        <span class="fake-grid">
          <span class="fake-card">
            <span class="fake-chart">
              <i style="--h:42%"></i><i style="--h:68%"></i><i style="--h:52%"></i><i style="--h:86%"></i><i style="--h:62%"></i>
            </span>
          </span>
          <span class="fake-card">
            <span class="fake-lines"><span></span><span></span><span></span></span>
            <span class="fake-donut"></span>
          </span>
        </span>
      </span>
    </span>`;
}

function hydrateFakeApps(root = document) {
  root.querySelectorAll('.fake-app').forEach((element) => {
    if (element.dataset.ready === 'true') return;
    element.innerHTML = fakeAppMarkup();
    element.dataset.ready = 'true';
  });
}

const VIEW_META = {
  home: {
    kicker: 'STUDIO OVERVIEW',
    title: 'Home',
    subtitle: 'Everything local, ready to capture',
  },
  snip: {
    kicker: 'ANNOTATION STUDIO',
    title: 'Snip',
    subtitle: 'Capture, mark up, and export with precision',
  },
  record: {
    kicker: 'RECORDING CONSOLE',
    title: 'Record',
    subtitle: 'Frame the screen and monitor every detail',
  },
  library: {
    kicker: 'CLIP LIBRARY',
    title: 'Library',
    subtitle: 'Review, save, and export recordings',
  },
};

const TOOLS = [
  { id: 'select', label: 'Select', icon: 'mouse-pointer', group: 0 },
  { id: 'arrow', label: 'Arrow', icon: 'arrow-up-right', group: 0 },
  { id: 'rect', label: 'Rectangle', icon: 'square', group: 0 },
  { id: 'ellipse', label: 'Ellipse', icon: 'circle', group: 0 },
  { id: 'pen', label: 'Pen', icon: 'pencil', group: 0 },
  { id: 'highlighter', label: 'Highlighter', icon: 'highlighter', group: 0 },
  { id: 'text', label: 'Text', icon: 'type', group: 0 },
  { id: 'step', label: 'Step badge', icon: 'hash', group: 0 },
  { id: 'redact', label: 'Redact', icon: 'shield-alert', group: 1 },
  { id: 'pixelate', label: 'Pixelate', icon: 'grid', group: 1 },
  { id: 'blur', label: 'Blur', icon: 'droplets', group: 1 },
  { id: 'crop', label: 'Crop', icon: 'crop', group: 2 },
];

const CLIPS = [
  {
    id: 'dual-a',
    library: 'staged',
    filename: 'rec_dual_20261227_172507.mp4',
    title: 'Dual Mode Recording',
    kind: 'dual',
    kindLabel: 'Dual',
    duration: '01:19',
    sizeLabel: '50.3 MB',
    resolution: '3584×2240',
    fps: 60,
    dual: true,
    follow: true,
    variant: 'library',
  },
  {
    id: 'dual-b',
    library: 'staged',
    filename: 'rec_dual_20261227_171905.mp4',
    title: 'Dual Mode Recording',
    kind: 'dual',
    kindLabel: 'Dual',
    duration: '00:31',
    sizeLabel: '7.7 MB',
    resolution: '3584×2240',
    fps: 60,
    dual: true,
    follow: true,
    variant: 'violet',
  },
  {
    id: 'dual-c',
    library: 'staged',
    filename: 'rec_dual_20261227_151439.mp4',
    title: 'Dual Mode Recording',
    kind: 'dual',
    kindLabel: 'Dual',
    duration: '00:42',
    sizeLabel: '7.9 MB',
    resolution: '3584×2240',
    fps: 60,
    dual: true,
    follow: false,
    variant: 'rose',
  },
  {
    id: 'saved-a',
    library: 'saved',
    filename: 'DualRecording_20261226_landscape.mp4',
    title: 'Dual recording landscape',
    kind: 'landscape',
    kindLabel: 'Landscape',
    duration: '02:04',
    sizeLabel: '23.1 MB',
    resolution: '1920×1080',
    fps: 60,
    dual: false,
    variant: 'rose',
  },
  {
    id: 'saved-b',
    library: 'saved',
    filename: 'Recording_20261225_144000.mp4',
    title: 'Desktop recording',
    kind: 'landscape',
    kindLabel: 'Landscape',
    duration: '00:48',
    sizeLabel: '7.8 MB',
    resolution: '1920×1080',
    fps: 60,
    dual: false,
    variant: 'violet',
  },
  {
    id: 'saved-c',
    library: 'saved',
    filename: 'Recording_region_20261224_101500.mp4',
    title: 'Region recording',
    kind: 'region',
    kindLabel: 'Region',
    duration: '00:22',
    sizeLabel: '4.2 MB',
    resolution: '1280×720',
    fps: 30,
    dual: false,
    variant: 'blue',
  },
];

const state = {
  view: 'home',
  activeTool: 'arrow',
  strokeWidth: 4,
  libraryTab: 'staged',
  selectedClipId: 'dual-a',
  search: '',
  drawerCollapsed: false,
  recording: false,
  recordingSeconds: 0,
};

const toastElement = document.getElementById('toast');
let toastTimer = null;

function showToast(message) {
  if (!toastElement) return;
  toastElement.textContent = message;
  toastElement.classList.add('is-visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastElement.classList.remove('is-visible');
  }, 2200);
}

function setView(view) {
  if (!VIEW_META[view]) return;
  state.view = view;
  document.querySelectorAll('[data-view-link]').forEach((element) => {
    if (element.classList.contains('nav-item')) {
      const active = element.dataset.viewLink === view;
      element.classList.toggle('is-active', active);
      if (active) {
        element.setAttribute('aria-current', 'page');
      } else {
        element.removeAttribute('aria-current');
      }
    }
  });
  document.querySelectorAll('[data-view-panel]').forEach((panel) => {
    panel.classList.toggle('is-active', panel.dataset.viewPanel === view);
  });
  const meta = VIEW_META[view];
  const kicker = document.getElementById('pageKicker');
  const title = document.getElementById('pageTitle');
  const subtitle = document.getElementById('pageSubtitle');
  if (kicker) kicker.textContent = meta.kicker;
  if (title) title.textContent = meta.title;
  if (subtitle) subtitle.textContent = meta.subtitle;
}

function renderToolDock() {
  const dock = document.getElementById('toolDock');
  if (!dock) return;
  let html = '';
  let previousGroup = null;
  TOOLS.forEach((tool) => {
    if (previousGroup !== null && tool.group !== previousGroup) {
      html += '<span class="tool-divider"></span>';
    }
    previousGroup = tool.group;
    html += `
      <button class="tool-button ${tool.id === state.activeTool ? 'is-active' : ''}" type="button" data-tool="${tool.id}" data-tooltip="${tool.label}" aria-label="${tool.label}">
        <span class="icon" data-icon="${tool.icon}"></span>
      </button>`;
  });
  dock.innerHTML = html;
  hydrateIcons(dock);
  dock.querySelectorAll('[data-tool]').forEach((button) => {
    button.addEventListener('click', () => {
      state.activeTool = button.dataset.tool;
      const tool = TOOLS.find((item) => item.id === state.activeTool);
      const label = document.getElementById('activeToolLabel');
      if (label && tool) label.textContent = tool.label;
      dock.querySelectorAll('.tool-button').forEach((item) => {
        item.classList.toggle('is-active', item.dataset.tool === state.activeTool);
      });
    });
  });
}

function currentClip() {
  return CLIPS.find((clip) => clip.id === state.selectedClipId) || CLIPS[0];
}

function renderClipList() {
  const list = document.getElementById('clipList');
  if (!list) return;
  const query = state.search.trim().toLowerCase();
  const visible = CLIPS.filter((clip) => {
    if (clip.library !== state.libraryTab) return false;
    if (!query) return true;
    return `${clip.filename} ${clip.title} ${clip.kindLabel}`.toLowerCase().includes(query);
  });

  if (visible.length === 0) {
    list.innerHTML = `<div class="clip-empty">No clips match this search.<br />Try another name or switch tabs.</div>`;
    return;
  }

  list.innerHTML = visible
    .map((clip) => {
      const selected = clip.id === state.selectedClipId;
      const variant = clip.variant || 'library';
      return `
        <button class="clip-card ${selected ? 'is-selected' : ''}" type="button" data-clip-id="${clip.id}">
          <span class="clip-thumb"><span class="fake-app" data-fake-app="${variant}"></span></span>
          <span class="clip-copy">
            <span class="clip-title-row">
              <span class="clip-kind kind-${clip.kind}">${clip.kindLabel}</span>
              <span class="clip-size">${clip.sizeLabel}</span>
            </span>
            <span class="clip-name">${clip.filename}</span>
            <span class="clip-sub">
              <span class="icon" data-icon="clock"></span>
              <span>${clip.duration} · ${clip.library === 'staged' ? 'Waiting for review' : 'Saved'}</span>
            </span>
          </span>
        </button>`;
    })
    .join('');

  hydrateFakeApps(list);
  list.querySelectorAll('[data-clip-id]').forEach((button) => {
    button.addEventListener('click', () => {
      state.selectedClipId = button.dataset.clipId;
      renderClipList();
      renderPreview();
    });
  });
}

function renderPreview() {
  const clip = currentClip();
  const staged = clip.library === 'staged';
  const title = document.getElementById('previewTitle');
  const status = document.getElementById('previewStatus');
  const filename = document.getElementById('previewFilename');
  const icon = document.getElementById('previewIcon');
  const splitExport = document.getElementById('splitExport');
  const exportBoth = document.getElementById('exportBothButton');
  const desktopLabel = document.getElementById('desktopLabel');
  const desktopMeta = document.getElementById('desktopMeta');
  const canvas = document.getElementById('previewCanvas');
  const desktopPlayer = document.getElementById('desktopPlayer');
  const portraitPlayer = document.getElementById('portraitPlayer');
  const metaPills = document.getElementById('previewMetaPills');
  const footer = document.querySelector('.preview-footer');

  if (!title || !status || !filename || !icon || !canvas || !desktopPlayer || !portraitPlayer) return;

  title.textContent = clip.title;
  status.textContent = staged ? 'Staged' : 'Saved';
  filename.textContent = clip.filename;
  icon.innerHTML = `<span class="icon">${iconMarkup(clip.dual ? 'columns' : 'monitor')}</span>`;

  if (splitExport) splitExport.style.display = staged && clip.dual ? '' : 'none';
  if (exportBoth) exportBoth.style.display = staged && clip.dual ? '' : 'none';

  const isPortraitSingle = !clip.dual && clip.kind === 'portrait';
  canvas.classList.toggle('is-single', !clip.dual);
  desktopPlayer.classList.toggle('is-portrait-single', isPortraitSingle);
  portraitPlayer.style.display = clip.dual ? '' : 'none';

  if (clip.dual) {
    desktopLabel.textContent = 'Desktop output · 16:9 · 1920×1080';
    desktopMeta.textContent = `Master ${clip.resolution}`;
  } else if (isPortraitSingle) {
    desktopLabel.textContent = `Mobile output · 9:16 · ${clip.resolution}`;
    desktopMeta.textContent = `${clip.fps} fps`;
  } else {
    desktopLabel.textContent = `${clip.kindLabel} recording · ${clip.resolution}`;
    desktopMeta.textContent = `${clip.fps} fps · H.264`;
  }

  if (desktopMeta) desktopMeta.style.display = clip.dual ? '' : 'none';
  document.querySelectorAll('.preview-canvas .video-art .fake-app').forEach((app) => {
    app.dataset.fakeApp = clip.variant || 'library';
  });
  document.querySelectorAll('.preview-canvas .video-art').forEach((art) => {
    const app = art.querySelector('.fake-app');
    if (app) app.dataset.ready = 'false';
  });
  hydrateFakeApps(canvas);

  if (metaPills) {
    metaPills.innerHTML = `
      <span>${clip.resolution}</span>
      <span>${clip.fps} fps</span>
      <span>H.264</span>
      <span>${clip.sizeLabel}</span>`;
  }

  if (footer) {
    const discard = footer.querySelector('.button-muted');
    if (discard) discard.style.display = staged ? '' : 'none';
  }
}

function openClip(clipId) {
  const clip = CLIPS.find((item) => item.id === clipId);
  if (!clip) return;
  state.libraryTab = clip.library;
  state.selectedClipId = clip.id;
  syncLibraryTabs();
  renderClipList();
  renderPreview();
  setView('library');
}

function syncLibraryTabs() {
  document.querySelectorAll('[data-library-tab]').forEach((button) => {
    const active = button.dataset.libraryTab === state.libraryTab;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
  });
}

function setupLibrary() {
  const stagedCount = document.getElementById('stagedCount');
  const savedCount = document.getElementById('savedCount');
  if (stagedCount) stagedCount.textContent = String(CLIPS.filter((clip) => clip.library === 'staged').length);
  if (savedCount) savedCount.textContent = String(CLIPS.filter((clip) => clip.library === 'saved').length);

  document.querySelectorAll('[data-library-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      state.libraryTab = button.dataset.libraryTab;
      const first = CLIPS.find((clip) => clip.library === state.libraryTab);
      if (first) state.selectedClipId = first.id;
      syncLibraryTabs();
      renderClipList();
      renderPreview();
    });
  });

  const search = document.getElementById('clipSearch');
  if (search) {
    search.addEventListener('input', () => {
      state.search = search.value;
      renderClipList();
    });
  }

  const collapse = document.getElementById('collapseDrawer');
  const reopen = document.getElementById('reopenDrawer');
  const layout = document.getElementById('libraryLayout');
  if (collapse && layout) {
    collapse.addEventListener('click', () => {
      state.drawerCollapsed = true;
      layout.classList.add('is-drawer-collapsed');
    });
  }
  if (reopen && layout) {
    reopen.addEventListener('click', () => {
      state.drawerCollapsed = false;
      layout.classList.remove('is-drawer-collapsed');
    });
  }

  if (layout) {
    layout.classList.toggle('is-drawer-collapsed', state.drawerCollapsed);
  }

  syncLibraryTabs();
  renderClipList();
  renderPreview();
}

function setupNavigation() {
  document.querySelectorAll('[data-view-link]').forEach((element) => {
    if (element.dataset.navReady === 'true') return;
    element.dataset.navReady = 'true';
    element.addEventListener('click', () => setView(element.dataset.viewLink));
  });
  document.querySelectorAll('[data-open-clip]').forEach((element) => {
    element.addEventListener('click', () => openClip(element.dataset.openClip));
  });
  document.querySelectorAll('[data-open-saved]').forEach((element) => {
    element.addEventListener('click', () => openClip(element.dataset.openSaved));
  });
}

function setupSnip() {
  document.querySelectorAll('[data-swatch]').forEach((swatch) => {
    swatch.addEventListener('click', () => {
      document.querySelectorAll('[data-swatch]').forEach((item) => item.classList.remove('is-active'));
      swatch.classList.add('is-active');
      const stroke = document.querySelector('.stroke-line');
      if (stroke) {
        stroke.style.background = `linear-gradient(90deg, ${swatch.style.getPropertyValue('--swatch')} 0 34%, rgba(255,255,255,0.16) 34% 100%)`;
      }
    });
  });

  const strokeControl = document.querySelector('.stroke-control');
  if (strokeControl) {
    strokeControl.style.cursor = 'pointer';
    strokeControl.addEventListener('click', () => {
      const widths = [2, 4, 6, 8];
      state.strokeWidth = widths[(widths.indexOf(state.strokeWidth) + 1) % widths.length];
      const value = document.getElementById('strokeValue');
      if (value) value.textContent = `${state.strokeWidth} px`;
      const label = document.querySelector('.selection-label');
      if (label) label.textContent = `Arrow · ${state.strokeWidth} px`;
    });
  }
}

function setupRecord() {
  const framingControl = document.getElementById('framingControl');
  const preview = document.getElementById('recordPreview');
  const title = document.getElementById('framingTitle');
  const info = document.getElementById('frameInfo');
  const framingCopy = {
    desktop: {
      title: 'Desktop 16:9',
      info: '16:9 · 1920×1080 · 60 fps',
    },
    portrait: {
      title: 'Portrait 9:16',
      info: '9:16 · 1080×1920 · 60 fps',
    },
    custom: {
      title: 'Custom region',
      info: 'Region · 1280×720 · 60 fps',
    },
    dual: {
      title: 'Dual Mode',
      info: '16:9 + 9:16 · 3584×2240 · 60 fps',
    },
  };

  if (framingControl && preview) {
    framingControl.querySelectorAll('[data-framing]').forEach((button) => {
      button.addEventListener('click', () => {
        const framing = button.dataset.framing;
        preview.dataset.framing = framing;
        framingControl.querySelectorAll('[data-framing]').forEach((item) => {
          item.classList.toggle('is-active', item === button);
        });
        const copy = framingCopy[framing];
        if (title && copy) title.textContent = copy.title;
        if (info && copy) info.textContent = copy.info;
      });
    });
  }

  document.querySelectorAll('[data-toggle]').forEach((toggle) => {
    toggle.addEventListener('click', () => toggle.classList.toggle('is-on'));
  });

  document.querySelectorAll('.option-row .segmented').forEach((group) => {
    group.querySelectorAll('button').forEach((button) => {
      button.addEventListener('click', () => {
        group.querySelectorAll('button').forEach((item) => item.classList.toggle('is-active', item === button));
      });
    });
  });

  const recordButton = document.getElementById('recordButton');
  const recordLabel = document.getElementById('recordButtonLabel');
  const recordTimer = document.getElementById('recordTimer');
  let recordingInterval = null;

  const formatTimer = (seconds) => {
    const minutes = String(Math.floor(seconds / 60)).padStart(2, '0');
    const remainder = String(seconds % 60).padStart(2, '0');
    return `${minutes}:${remainder}`;
  };

  if (recordButton && recordLabel && recordTimer) {
    recordButton.addEventListener('click', () => {
      state.recording = !state.recording;
      recordButton.classList.toggle('is-recording', state.recording);
      if (state.recording) {
        state.recordingSeconds = 0;
        recordLabel.textContent = 'Stop recording';
        recordTimer.textContent = '00:00';
        recordingInterval = window.setInterval(() => {
          state.recordingSeconds += 1;
          recordTimer.textContent = formatTimer(state.recordingSeconds);
        }, 1000);
      } else {
        window.clearInterval(recordingInterval);
        recordingInterval = null;
        state.recordingSeconds = 0;
        recordLabel.textContent = 'Start recording';
        recordTimer.textContent = '⌘⌥R';
      }
    });
  }

  const meter = document.getElementById('levelMeter');
  const dbLabel = document.getElementById('dbLabel');
  if (meter) {
    const bars = Array.from(meter.querySelectorAll('i'));
    window.setInterval(() => {
      const base = state.recording ? 9 : 6;
      const jitter = Math.round(Math.sin(Date.now() / 190) * 2 + Math.random() * 2);
      const lit = Math.max(3, Math.min(bars.length, base + jitter));
      bars.forEach((bar, index) => {
        bar.classList.toggle('is-lit', index < lit && index < 10);
        bar.classList.toggle('is-warm', index >= 10 && index < 12 && index < lit);
        bar.classList.toggle('is-hot', index >= 12 && index < lit);
      });
      if (dbLabel) {
        const db = state.recording ? -9 : -12 + jitter;
        dbLabel.textContent = `${db < 0 ? '−' : ''}${Math.abs(db)} dB`;
      }
    }, 280);
  }
}

function setupGlobalActions() {
  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-toast]');
    if (target) showToast(target.dataset.toast);
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      const layout = document.getElementById('libraryLayout');
      if (layout && state.view === 'library' && state.drawerCollapsed) {
        state.drawerCollapsed = false;
        layout.classList.remove('is-drawer-collapsed');
      }
    }
  });
}

hydrateIcons();
hydrateFakeApps();
renderToolDock();
setupLibrary();
setupNavigation();
setupSnip();
setupRecord();
setupGlobalActions();
setView('home');
