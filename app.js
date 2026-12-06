import { generateStrongPassphrase, isValidPassphrase } from './crypto.js';
import {
  getActiveHierarchyCounts,
  getAllData,
  getAppMeta,
  importParsedInventory,
  saveDevice,
  saveDistrict,
  savePostWithDevices,
  setMeta,
  softDeleteDevice,
  softDeleteDistrict,
  softDeletePost
} from './db.js';
import { parseMarkdownInventory } from './md-parser.js';
import {
  AuthRequiredError,
  disconnectOneDrive,
  getRedirectUri,
  handleOAuthCallbackIfPresent,
  isIosStandalonePwa,
  isValidClientId,
  startOAuthLogin,
  syncWithOneDrive
} from './onedrive.js';

const DEFAULT_KIT_DEVICES = [
  'Kompyuter',
  'Detector',
  'Jammer',
  'Spoofer',
  'Panel-Shimol',
  'Panel-Sharq',
  'Panel-Janub',
  "Panel-G'arb",
  'Rele'
];

const state = {
  view: 'districts', // 'districts' | 'posts' | 'devices'
  selectedDistrictId: null,
  selectedPostId: null,
  data: { districts: [], posts: [], devices: [] },
  meta: { clientId: '', syncPassphrase: '', lastSyncedAt: null, pendingChanges: 0, authState: null },
  isSyncing: false
};

const pendingNoteTimers = new Map();
const pendingNoteFlushers = new Map();

const dom = {
  btnHome: document.getElementById('btn-home'),
  btnBack: document.getElementById('btn-back'),
  btnUpdate: document.getElementById('btn-update'),
  btnUpdateLabel: document.getElementById('btn-update-label'),
  pendingBadge: document.getElementById('pending-badge'),
  btnSettings: document.getElementById('btn-settings'),
  networkStatus: document.getElementById('network-status'),
  networkLabel: document.getElementById('network-label'),
  breadcrumbs: document.getElementById('breadcrumbs'),
  commandActions: document.getElementById('command-actions'),
  mainView: document.getElementById('main-view'),
  modalBackdrop: document.getElementById('modal-backdrop'),
  modalTitle: document.getElementById('modal-title'),
  modalBody: document.getElementById('modal-body'),
  btnModalClose: document.getElementById('btn-modal-close'),
  toastContainer: document.getElementById('toast-container')
};

/* ---------------- Safe DOM Builder (Zero innerHTML) ---------------- */

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(props)) {
    if (val === undefined || val === null || val === false) continue;
    if (key === 'className') {
      node.className = val;
    } else if (key === 'text') {
      node.textContent = String(val);
    } else if (key === 'value') {
      node.value = String(val);
    } else if (key.startsWith('on') && typeof val === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (key === 'dataset' && typeof val === 'object') {
      for (const [dk, dv] of Object.entries(val)) {
        node.dataset[dk] = String(dv);
      }
    } else if (val === true) {
      node.setAttribute(key, '');
    } else {
      node.setAttribute(key, String(val));
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

function clearNode(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

/* ---------------- Tactical Toast & Clipboard ---------------- */

function showToast(message, variant = 'ok') {
  const toast = el('div', {
    className: `toast${variant === 'warn' ? ' is-warn' : variant === 'error' ? ' is-error' : ''}`,
    text: message
  });
  dom.toastContainer.appendChild(toast);
  window.setTimeout(() => {
    toast.remove();
  }, 3200);
}

async function copyText(text, label = 'Nusxa') {
  const clean = (text || '').trim();
  if (!clean) {
    showToast(`${label} bo'sh`, 'warn');
    return false;
  }

  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(clean);
      showToast(`[ COPIED ✓ ] ${clean}`);
      return true;
    }
  } catch {
    // Fallback below
  }

  try {
    const helper = document.createElement('textarea');
    helper.value = clean;
    helper.setAttribute('readonly', '');
    helper.style.position = 'fixed';
    helper.style.top = '0';
    helper.style.left = '0';
    helper.style.fontSize = '16px';
    helper.style.opacity = '0';
    document.body.appendChild(helper);
    helper.focus({ preventScroll: true });
    helper.select();
    helper.setSelectionRange(0, clean.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(helper);
    if (ok) {
      showToast(`[ COPIED ✓ ] ${clean}`);
      return true;
    }
  } catch {
    // Ignore
  }

  showToast('Nusxalab bo‘lmadi', 'error');
  return false;
}

/* ---------------- Modal Controller ---------------- */

function openModal(title, contentNode) {
  dom.modalTitle.textContent = title;
  clearNode(dom.modalBody);
  dom.modalBody.appendChild(contentNode);
  dom.modalBackdrop.classList.remove('hidden');
  const firstInput = dom.modalBody.querySelector('input, textarea, button');
  if (firstInput) {
    window.setTimeout(() => firstInput.focus(), 20);
  }
}

function closeModal() {
  dom.modalBackdrop.classList.add('hidden');
  clearNode(dom.modalBody);
}

function openConfirmModal({ title, message, confirmLabel = "O'CHIRISH", onConfirm }) {
  const content = el(
    'div',
    { className: 'form-grid' },
    el('p', { className: 'empty-desc', text: message }),
    el(
      'div',
      { className: 'modal-actions' },
      el('div', { className: 'modal-actions-right' },
        el('button', { type: 'button', className: 'btn btn-ghost', text: 'BEKOR QILISH', onClick: closeModal }),
        el('button', {
          type: 'button',
          className: 'btn btn-danger',
          text: confirmLabel,
          onClick: async () => {
            await onConfirm();
            closeModal();
          }
        })
      )
    )
  );
  openModal(title, content);
}

/* ---------------- Data Refresh & Helpers ---------------- */

async function reloadState() {
  const [data, meta] = await Promise.all([getAllData(), getAppMeta()]);
  state.data = data;
  state.meta = meta;
  ensureValidSelection();
  renderAll();
}

function getActiveDistricts() {
  return state.data.districts
    .filter((d) => d.deletedAt === null)
    .sort((a, b) => a.name.localeCompare(b.name, 'uz'));
}

function getActivePostsForDistrict(districtId) {
  return state.data.posts
    .filter((p) => p.deletedAt === null && p.districtId === districtId)
    .sort((a, b) => a.name.localeCompare(b.name, 'uz'));
}

function getActiveDevicesForPost(postId) {
  return state.data.devices
    .filter((dev) => dev.deletedAt === null && dev.postId === postId)
    .sort((a, b) => {
      const orderDiff = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
      if (orderDiff !== 0) return orderDiff;
      return a.name.localeCompare(b.name, 'uz');
    });
}

function ensureValidSelection() {
  const activeDistricts = getActiveDistricts();
  if (state.view === 'posts' || state.view === 'devices') {
    const dist = activeDistricts.find((d) => d.id === state.selectedDistrictId);
    if (!dist) {
      state.view = 'districts';
      state.selectedDistrictId = null;
      state.selectedPostId = null;
      return;
    }
  }
  if (state.view === 'devices') {
    const posts = getActivePostsForDistrict(state.selectedDistrictId);
    const post = posts.find((p) => p.id === state.selectedPostId);
    if (!post) {
      state.view = 'posts';
      state.selectedPostId = null;
    }
  }
}

async function flushPendingNotes() {
  const flushers = Array.from(pendingNoteFlushers.values());
  pendingNoteFlushers.clear();
  for (const timer of pendingNoteTimers.values()) {
    window.clearTimeout(timer);
  }
  pendingNoteTimers.clear();
  for (const fn of flushers) {
    await fn();
  }
}

function updateHeaderStatus() {
  const online = navigator.onLine;
  dom.networkStatus.className = `net-pill ${online ? 'is-online' : 'is-offline'}`;
  dom.networkLabel.textContent = online ? 'ONLINE' : 'OFFLINE';

  const pending = state.meta.pendingChanges || 0;
  if (pending > 0) {
    dom.pendingBadge.textContent = String(pending);
    dom.pendingBadge.classList.remove('hidden');
  } else {
    dom.pendingBadge.classList.add('hidden');
  }

  dom.btnUpdate.classList.toggle('is-syncing', state.isSyncing);
  dom.btnUpdate.disabled = state.isSyncing;
  dom.btnUpdateLabel.textContent = state.isSyncing ? 'SYNCING...' : 'UPDATE';
}

/* ---------------- Renderers ---------------- */

function renderBreadcrumbsAndActions() {
  clearNode(dom.breadcrumbs);
  clearNode(dom.commandActions);

  const dist = state.selectedDistrictId
    ? getActiveDistricts().find((d) => d.id === state.selectedDistrictId)
    : null;
  const post =
    dist && state.selectedPostId
      ? getActivePostsForDistrict(dist.id).find((p) => p.id === state.selectedPostId)
      : null;

  if (state.view === 'districts') {
    dom.btnBack.classList.add('hidden');
    dom.breadcrumbs.appendChild(el('span', { className: 'crumb-current', text: 'TUMANLAR' }));
    dom.commandActions.appendChild(
      el('button', {
        type: 'button',
        className: 'btn btn-primary',
        text: '+ YANGI TUMAN',
        onClick: () => openDistrictModal(null)
      })
    );
    return;
  }

  dom.btnBack.classList.remove('hidden');

  dom.breadcrumbs.appendChild(
    el('button', {
      type: 'button',
      className: 'crumb-btn',
      text: 'TUMANLAR',
      onClick: async () => {
        await flushPendingNotes();
        state.view = 'districts';
        state.selectedDistrictId = null;
        state.selectedPostId = null;
        renderAll();
      }
    })
  );
  dom.breadcrumbs.appendChild(el('span', { className: 'crumb-sep', text: '/' }));

  if (state.view === 'posts' && dist) {
    dom.breadcrumbs.appendChild(el('span', { className: 'crumb-current', text: dist.name }));
    dom.commandActions.appendChild(
      el('button', {
        type: 'button',
        className: 'btn btn-primary',
        text: '+ YANGI POST',
        onClick: () => openPostModal(dist.id, null)
      })
    );
    return;
  }

  if (state.view === 'devices' && dist && post) {
    dom.breadcrumbs.appendChild(
      el('button', {
        type: 'button',
        className: 'crumb-btn',
        text: dist.name,
        onClick: async () => {
          await flushPendingNotes();
          state.view = 'posts';
          state.selectedPostId = null;
          renderAll();
        }
      })
    );
    dom.breadcrumbs.appendChild(el('span', { className: 'crumb-sep', text: '/' }));
    dom.breadcrumbs.appendChild(el('span', { className: 'crumb-current', text: post.name }));

    dom.commandActions.appendChild(
      el('button', {
        type: 'button',
        className: 'btn btn-primary',
        text: "+ QURILMA QO'SHISH",
        onClick: async () => {
          await flushPendingNotes();
          openDeviceModal(post.id, null);
        }
      })
    );
  }
}

function renderDistrictsView() {
  const districts = getActiveDistricts();
  const activePosts = state.data.posts.filter((p) => p.deletedAt === null);

  dom.mainView.appendChild(
    el(
      'div',
      { className: 'section-meta' },
      el('h1', { className: 'section-heading', text: 'LEVEL 01 // TUMAN PAPKALARI' }),
      el('span', { className: 'section-count', text: `${districts.length} TA TUMAN` })
    )
  );

  if (districts.length === 0) {
    dom.mainView.appendChild(
      el(
        'div',
        { className: 'empty-panel' },
        el('div', { className: 'empty-code', text: 'NO SECTORS REGISTERED' }),
        el('p', {
          className: 'empty-desc',
          text: "Hali tumanlar kiritilmagan. '+ YANGI TUMAN' tugmasini bosing yoki Sozlamalar (⚙) orqali .md fayldan import qiling."
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          text: '+ YANGI TUMAN',
          onClick: () => openDistrictModal(null)
        })
      )
    );
    return;
  }

  const grid = el('div', { className: 'folder-grid' });

  for (const dist of districts) {
    const postCount = activePosts.filter((p) => p.districtId === dist.id).length;

    const openDistrict = () => {
      state.view = 'posts';
      state.selectedDistrictId = dist.id;
      state.selectedPostId = null;
      renderAll();
    };

    const cardMain = el(
      'div',
      {
        className: 'folder-card-main',
        role: 'button',
        tabindex: '0',
        onClick: openDistrict,
        onKeydown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openDistrict();
          }
        }
      },
      el('span', { className: 'folder-tab-label', text: 'SECTOR // FOLDER' }),
      el(
        'div',
        { className: 'folder-title-row' },
        el('h2', { className: 'folder-title', text: dist.name }),
        el('span', { className: 'folder-stat-pill', text: `${postCount} POST` })
      )
    );

    const cardFooter = el(
      'div',
      { className: 'folder-footer' },
      el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-sm',
        text: 'OCHISH ▶',
        onClick: openDistrict
      }),
      el(
        'div',
        { className: 'folder-footer-actions' },
        el('button', {
          type: 'button',
          className: 'btn btn-edit btn-sm',
          text: 'EDIT',
          onClick: () => openDistrictModal(dist)
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-danger btn-sm',
          text: 'DEL',
          onClick: () =>
            openConfirmModal({
              title: "TUMANNI O'CHIRISH",
              message: `"${dist.name}" tumani va uning ichidagi ${postCount} ta post (barcha qurilmalari bilan) o'chirilsinmi?`,
              onConfirm: async () => {
                await softDeleteDistrict(dist.id);
                await reloadState();
                showToast('Tuman o‘chirildi', 'warn');
              }
            })
        })
      )
    );

    grid.appendChild(el('article', { className: 'folder-card' }, cardMain, cardFooter));
  }

  dom.mainView.appendChild(grid);
}

function renderPostsView() {
  const posts = getActivePostsForDistrict(state.selectedDistrictId);
  const activeDevices = state.data.devices.filter((dev) => dev.deletedAt === null);

  dom.mainView.appendChild(
    el(
      'div',
      { className: 'section-meta' },
      el('h1', { className: 'section-heading', text: 'LEVEL 02 // HARBIY POSTLAR' }),
      el('span', { className: 'section-count', text: `${posts.length} TA POST` })
    )
  );

  if (posts.length === 0) {
    dom.mainView.appendChild(
      el(
        'div',
        { className: 'empty-panel' },
        el('div', { className: 'empty-code', text: 'NO POSTS IN THIS SECTOR' }),
        el('p', {
          className: 'empty-desc',
          text: "Bu tumanda hali postlar yo'q. '+ YANGI POST' tugmasi orqali post va 8 ta qurilma komplektini qo'shing."
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          text: '+ YANGI POST',
          onClick: () => openPostModal(state.selectedDistrictId, null)
        })
      )
    );
    return;
  }

  const grid = el('div', { className: 'folder-grid' });

  for (const post of posts) {
    const devCount = activeDevices.filter((dev) => dev.postId === post.id).length;

    const openPost = () => {
      state.view = 'devices';
      state.selectedPostId = post.id;
      renderAll();
    };

    const coordStrip = el(
      'div',
      { className: 'coord-strip' },
      el('span', {
        className: `coord-value${post.coordinates ? '' : ' coord-empty'}`,
        text: post.coordinates || 'Koordinata kiritilmagan'
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-copy btn-sm',
        text: 'COPY',
        title: 'Koordinatani nusxalash',
        onClick: (e) => {
          e.stopPropagation();
          copyText(post.coordinates, 'Koordinata');
        }
      })
    );

    const cardMain = el(
      'div',
      {
        className: 'folder-card-main',
        role: 'button',
        tabindex: '0',
        onClick: openPost,
        onKeydown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openPost();
          }
        }
      },
      el('span', { className: 'folder-tab-label', text: 'POST // OUTPOST' }),
      el(
        'div',
        { className: 'folder-title-row' },
        el('h2', { className: 'folder-title', text: post.name }),
        el('span', { className: 'folder-stat-pill', text: `${devCount} QURILMA` })
      ),
      el('p', {
        className: 'folder-location',
        text: post.location || 'Joylashuv kiritilmagan'
      })
    );

    const cardFooter = el(
      'div',
      { className: 'folder-footer' },
      el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-sm',
        text: 'QURILMALAR ▶',
        onClick: openPost
      }),
      el(
        'div',
        { className: 'folder-footer-actions' },
        el('button', {
          type: 'button',
          className: 'btn btn-edit btn-sm',
          text: 'EDIT',
          onClick: () => openPostModal(state.selectedDistrictId, post)
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-danger btn-sm',
          text: 'DEL',
          onClick: () =>
            openConfirmModal({
              title: "POSTNI O'CHIRISH",
              message: `"${post.name}" posti va undagi ${devCount} ta qurilma o'chirilsinmi?`,
              onConfirm: async () => {
                await softDeletePost(post.id);
                await reloadState();
                showToast('Post o‘chirildi', 'warn');
              }
            })
        })
      )
    );

    grid.appendChild(el('article', { className: 'folder-card' }, cardMain, coordStrip, cardFooter));
  }

  dom.mainView.appendChild(grid);
}

function renderDevicesView() {
  const post = state.data.posts.find((p) => p.id === state.selectedPostId && p.deletedAt === null);
  if (!post) return;

  const devices = getActiveDevicesForPost(post.id);

  // Post Header Telemetry Banner
  const banner = el(
    'section',
    { className: 'post-banner' },
    el(
      'div',
      { className: 'post-banner-info' },
      el('span', { className: 'folder-tab-label', text: 'LEVEL 03 // POST KOMPLEKTI' }),
      el('h1', { className: 'post-banner-title', text: post.name }),
      el('p', {
        className: 'post-banner-loc',
        text: post.location || "O'rnatilgan joylashuv kiritilmagan"
      }),
      el(
        'div',
        { className: 'post-banner-coord' },
        el('span', {
          className: `coord-value${post.coordinates ? '' : ' coord-empty'}`,
          text: post.coordinates || 'Koordinata kiritilmagan'
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-copy btn-sm',
          text: 'COPY KOORDINATA',
          onClick: () => copyText(post.coordinates, 'Koordinata')
        })
      )
    ),
    el(
      'div',
      { className: 'command-actions' },
      el('button', {
        type: 'button',
        className: 'btn btn-edit',
        text: 'POSTNI TAHRIRLASH',
        onClick: async () => {
          await flushPendingNotes();
          openPostModal(post.districtId, post);
        }
      })
    )
  );

  dom.mainView.appendChild(banner);

  dom.mainView.appendChild(
    el(
      'div',
      { className: 'section-meta' },
      el('h2', { className: 'section-heading', text: 'QURILMALAR RO‘YXATI' }),
      el('span', { className: 'section-count', text: `${devices.length} TA QURILMA` })
    )
  );

  if (devices.length === 0) {
    dom.mainView.appendChild(
      el(
        'div',
        { className: 'empty-panel' },
        el('div', { className: 'empty-code', text: 'NO DEVICES IN POST' }),
        el('p', {
          className: 'empty-desc',
          text: "Bu postda hali qurilmalar yo'q. '+ QURILMA QO'SHISH' tugmasini bosing."
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          text: "+ QURILMA QO'SHISH",
          onClick: () => openDeviceModal(post.id, null)
        })
      )
    );
    return;
  }

  // Device rows: NO numbers in front, NO green/red status dots!
  const list = el('div', { className: 'device-list' });
  const noteInputs = [];

  const autoResizeNote = (ta) => {
    ta.style.height = 'auto';
    const nextHeight = Math.min(Math.max(ta.scrollHeight, 42), 220);
    ta.style.height = `${nextHeight}px`;
  };

  for (const dev of devices) {
    const nameInput = el('input', {
      type: 'text',
      className: 'device-name-input',
      placeholder: 'Qurilma nomi',
      'aria-label': `${dev.name} nomi`,
      value: dev.name || ''
    });

    const ipInput = el('input', {
      type: 'text',
      className: 'device-ip-input is-mono',
      placeholder: 'IP addresi',
      'aria-label': `${dev.name} IP addresi`,
      value: dev.ip || ''
    });

    const noteInput = el('textarea', {
      className: 'device-note-input',
      rows: '1',
      placeholder: 'Muammo yoki izoh yozing...',
      'aria-label': `${dev.name} muammo maydoni`,
      value: dev.note || ''
    });
    noteInputs.push(noteInput);

    const commitDeviceSave = async ({ restoreEmptyName = false } = {}) => {
      const idx = state.data.devices.findIndex((d) => d.id === dev.id);
      const current = idx !== -1 ? state.data.devices[idx] : dev;
      if (!current || current.deletedAt !== null) return;

      const rawName = nameInput.value.trim();
      if (!rawName && !restoreEmptyName) {
        return;
      }
      const nextName = (rawName || current.name || 'Qurilma').slice(0, 160);
      if (!rawName && restoreEmptyName) {
        nameInput.value = nextName;
      }
      const nextIp = ipInput.value.replace(/\r\n/g, '\n').trim().slice(0, 120);
      const nextNote = noteInput.value.replace(/\r\n/g, '\n').trim().slice(0, 2000);

      if (nextName === current.name && nextIp === current.ip && nextNote === current.note) {
        return;
      }

      const saved = await saveDevice({
        id: dev.id,
        postId: post.id,
        sortOrder: current.sortOrder,
        name: nextName,
        ip: nextIp,
        note: nextNote
      });
      if (saved) {
        if (idx !== -1) {
          state.data.devices[idx] = saved;
        }
        state.meta = await getAppMeta();
        updateHeaderStatus();
      }
    };

    const scheduleDeviceSave = () => {
      if (pendingNoteTimers.has(dev.id)) {
        window.clearTimeout(pendingNoteTimers.get(dev.id));
      }
      pendingNoteFlushers.set(dev.id, () => commitDeviceSave({ restoreEmptyName: true }));
      const timer = window.setTimeout(async () => {
        pendingNoteTimers.delete(dev.id);
        pendingNoteFlushers.delete(dev.id);
        await commitDeviceSave({ restoreEmptyName: false });
      }, 350);
      pendingNoteTimers.set(dev.id, timer);
    };

    const flushFieldOnBlur = async () => {
      if (pendingNoteTimers.has(dev.id)) {
        window.clearTimeout(pendingNoteTimers.get(dev.id));
        pendingNoteTimers.delete(dev.id);
      }
      pendingNoteFlushers.delete(dev.id);
      await commitDeviceSave({ restoreEmptyName: true });
    };

    nameInput.addEventListener('input', scheduleDeviceSave);
    nameInput.addEventListener('blur', flushFieldOnBlur);

    ipInput.addEventListener('input', scheduleDeviceSave);
    ipInput.addEventListener('blur', flushFieldOnBlur);

    noteInput.addEventListener('input', () => {
      autoResizeNote(noteInput);
      scheduleDeviceSave();
    });
    noteInput.addEventListener('blur', flushFieldOnBlur);

    const row = el(
      'article',
      { className: 'device-row' },
      el(
        'div',
        { className: 'device-name-col' },
        el('span', { className: 'device-field-tag', text: 'QURILMA NOMI' }),
        nameInput
      ),
      el(
        'div',
        { className: 'device-ip-col' },
        el('span', { className: 'device-field-tag', text: 'IP ADDRESI' }),
        el(
          'div',
          { className: 'device-ip-row' },
          ipInput,
          el('button', {
            type: 'button',
            className: 'btn btn-copy btn-sm',
            text: 'COPY',
            title: 'IP manzilni nusxalash',
            onClick: () => copyText(ipInput.value, 'IP manzil')
          })
        )
      ),
      el(
        'div',
        { className: 'device-note-col' },
        el('span', { className: 'device-field-tag', text: 'MUAMMO / IZOH' }),
        noteInput
      )
    );

    list.appendChild(row);
  }

  dom.mainView.appendChild(list);
  window.requestAnimationFrame(() => {
    for (const ta of noteInputs) {
      if (ta.value) {
        autoResizeNote(ta);
      }
    }
  });
}

function renderAll() {
  updateHeaderStatus();
  renderBreadcrumbsAndActions();
  clearNode(dom.mainView);

  if (state.view === 'districts') {
    renderDistrictsView();
  } else if (state.view === 'posts') {
    renderPostsView();
  } else if (state.view === 'devices') {
    renderDevicesView();
  }
}

/* ---------------- Modals ---------------- */

function openDistrictModal(district) {
  const isEdit = Boolean(district);
  const nameInput = el('input', {
    type: 'text',
    className: 'form-input',
    placeholder: 'Masalan: Chirchiq tumani',
    value: district ? district.name : ''
  });

  const form = el(
    'form',
    {
      className: 'form-grid',
      onSubmit: async (e) => {
        e.preventDefault();
        try {
          await saveDistrict({ id: district ? district.id : null, name: nameInput.value });
          closeModal();
          await reloadState();
          showToast(isEdit ? 'Tuman yangilandi' : 'Yangi tuman qo‘shildi');
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    },
    el(
      'div',
      { className: 'form-field' },
      el('label', { className: 'form-label', text: 'Tuman nomi' }),
      nameInput
    ),
    el(
      'div',
      { className: 'modal-actions' },
      el(
        'div',
        { className: 'modal-actions-right' },
        el('button', { type: 'button', className: 'btn btn-ghost', text: 'BEKOR QILISH', onClick: closeModal }),
        el('button', { type: 'submit', className: 'btn btn-primary', text: 'SAQLASH' })
      )
    )
  );

  openModal(isEdit ? 'TUMANNI TAHRIRLASH' : 'YANGI TUMAN QO‘SHISH', form);
}

function openPostModal(districtId, post) {
  const isEdit = Boolean(post);

  const nameInput = el('input', {
    type: 'text',
    className: 'form-input',
    placeholder: 'Masalan: Post-04 (Shimoliy)',
    value: post ? post.name : ''
  });
  const locInput = el('input', {
    type: 'text',
    className: 'form-input',
    placeholder: "Qayerga o'rnatilgani (masalan: Asosiy kirish darvozasi)",
    value: post ? post.location : ''
  });
  const coordInput = el('input', {
    type: 'text',
    className: 'form-input is-mono',
    placeholder: '41.311081, 69.240562',
    value: post ? post.coordinates : ''
  });

  const draftRows = [];
  const rowsContainer = el('div', { className: 'kit-rows' });

  function addDraftRow(initial = { name: '', ip: '', note: '' }) {
    const rowName = el('input', {
      type: 'text',
      className: 'form-input',
      placeholder: 'Qurilma nomi',
      value: initial.name
    });
    const rowIp = el('input', {
      type: 'text',
      className: 'form-input is-mono',
      placeholder: '192.168.1.10',
      value: initial.ip
    });
    const rowNote = el('input', {
      type: 'text',
      className: 'form-input',
      placeholder: 'Muammo / izoh',
      value: initial.note
    });

    const item = { rowName, rowIp, rowNote };
    const rowEl = el(
      'div',
      { className: 'kit-row' },
      rowName,
      rowIp,
      rowNote,
      el('button', {
        type: 'button',
        className: 'btn btn-danger btn-sm',
        text: '✕',
        title: 'Qatorni olib tashlash',
        onClick: () => {
          const idx = draftRows.indexOf(item);
          if (idx !== -1) draftRows.splice(idx, 1);
          rowEl.remove();
        }
      })
    );
    item.el = rowEl;
    draftRows.push(item);
    rowsContainer.appendChild(rowEl);
  }

  if (!isEdit) {
    for (const defaultName of DEFAULT_KIT_DEVICES) {
      addDraftRow({ name: defaultName, ip: '', note: '' });
    }
  }

  const kitSection = isEdit
    ? null
    : el(
        'div',
        { className: 'kit-section' },
        el(
          'div',
          { className: 'kit-header' },
          el('span', { className: 'form-label', text: '9 TA QURILMA KOMPLEKTI' }),
          el(
            'div',
            { className: 'command-actions' },
            el('button', {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              text: "STANDART NOMLARNI TO'LDIRISH",
              onClick: () => {
                draftRows.forEach((r, idx) => {
                  if (!r.rowName.value.trim()) {
                    r.rowName.value = DEFAULT_KIT_DEVICES[idx] || `Qurilma-${idx + 1}`;
                  }
                });
              }
            }),
            el('button', {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              text: '+ QATOR',
              onClick: () => addDraftRow()
            })
          )
        ),
        rowsContainer
      );

  const form = el(
    'form',
    {
      className: 'form-grid',
      onSubmit: async (e) => {
        e.preventDefault();
        try {
          const drafts = isEdit
            ? null
            : draftRows.map((r, idx) => ({
                sortOrder: idx,
                name: r.rowName.value.trim() || `Qurilma-${idx + 1}`,
                ip: r.rowIp.value,
                note: r.rowNote.value
              }));

          await savePostWithDevices(
            {
              id: post ? post.id : null,
              districtId,
              name: nameInput.value,
              location: locInput.value,
              coordinates: coordInput.value
            },
            drafts
          );
          closeModal();
          await reloadState();
          showToast(isEdit ? 'Post yangilandi' : 'Post va qurilmalar saqlandi');
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    },
    el(
      'div',
      { className: 'form-field' },
      el('label', { className: 'form-label', text: 'Post nomi' }),
      nameInput
    ),
    el(
      'div',
      { className: 'form-field' },
      el('label', { className: 'form-label', text: "O'rnatilgan joylashuvi" }),
      locInput
    ),
    el(
      'div',
      { className: 'form-field' },
      el('label', { className: 'form-label', text: 'Koordinatalar' }),
      coordInput
    ),
    kitSection,
    el(
      'div',
      { className: 'modal-actions' },
      el(
        'div',
        { className: 'modal-actions-right' },
        el('button', { type: 'button', className: 'btn btn-ghost', text: 'BEKOR QILISH', onClick: closeModal }),
        el('button', { type: 'submit', className: 'btn btn-primary', text: 'SAQLASH' })
      )
    )
  );

  openModal(isEdit ? 'POSTNI TAHRIRLASH' : 'YANGI POST (+ 9 QURILMA)', form);
}

function openDeviceModal(postId, device) {
  const isEdit = Boolean(device);

  const nameInput = el('input', {
    type: 'text',
    className: 'form-input',
    placeholder: 'Masalan: Kamera-1',
    value: device ? device.name : ''
  });
  const ipInput = el('input', {
    type: 'text',
    className: 'form-input is-mono',
    placeholder: '192.168.10.21',
    value: device ? device.ip : ''
  });
  const noteInput = el('textarea', {
    className: 'form-textarea',
    placeholder: 'Muammo yoki texnik izoh...',
    value: device ? device.note : ''
  });

  const deleteBtn = isEdit
    ? el('button', {
        type: 'button',
        className: 'btn btn-danger',
        text: "O'CHIRISH",
        onClick: () => {
          openConfirmModal({
            title: "QURILMANI O'CHIRISH",
            message: `"${device.name}" qurilmasi postdan o'chirilsinmi?`,
            onConfirm: async () => {
              await softDeleteDevice(device.id);
              await reloadState();
              showToast('Qurilma o‘chirildi', 'warn');
            }
          });
        }
      })
    : null;

  const form = el(
    'form',
    {
      className: 'form-grid',
      onSubmit: async (e) => {
        e.preventDefault();
        try {
          await saveDevice({
            id: device ? device.id : null,
            postId,
            sortOrder: device ? device.sortOrder : undefined,
            name: nameInput.value,
            ip: ipInput.value,
            note: noteInput.value
          });
          closeModal();
          await reloadState();
          showToast(isEdit ? 'Qurilma yangilandi' : 'Yangi qurilma qo‘shildi');
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    },
    el(
      'div',
      { className: 'form-field' },
      el('label', { className: 'form-label', text: 'Qurilma nomi' }),
      nameInput
    ),
    el(
      'div',
      { className: 'form-field' },
      el('label', { className: 'form-label', text: 'IP addresi' }),
      ipInput
    ),
    el(
      'div',
      { className: 'form-field' },
      el('label', { className: 'form-label', text: 'Muammo / Izoh maydoni' }),
      noteInput
    ),
    el(
      'div',
      { className: 'modal-actions' },
      deleteBtn,
      el(
        'div',
        { className: 'modal-actions-right' },
        el('button', { type: 'button', className: 'btn btn-ghost', text: 'BEKOR QILISH', onClick: closeModal }),
        el('button', { type: 'submit', className: 'btn btn-primary', text: 'SAQLASH' })
      )
    )
  );

  openModal(isEdit ? 'QURILMANI TAHRIRLASH' : "YANGI QURILMA QO'SHISH", form);
}

function openSettingsModal() {
  const counts = getActiveHierarchyCounts(state.data);
  const iosStandaloneNotice = isIosStandalonePwa()
    ? el(
        'p',
        {
          className: 'ios-notice',
          text: "iPhone Home Screen (standalone) rejimida Microsoft login alohida oynada ochilishi va sessiyani qaytarmasligi mumkin. Agar ulanishda xato chiqsa, ilovani Safari'ning o'zida ochib OneDrive'ga ulaning."
        }
      )
    : null;

  const redirectUri = getRedirectUri();
  const redirectInput = el('input', {
    type: 'text',
    className: 'form-input is-mono',
    readonly: true,
    value: redirectUri
  });

  const clientIdInput = el('input', {
    type: 'text',
    className: 'form-input is-mono',
    placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
    value: state.meta.clientId || ''
  });

  const passphraseInput = el('input', {
    type: 'password',
    className: 'form-input is-mono',
    placeholder: 'Kamida 8 belgili maxfiy shifrlash kaliti...',
    autocomplete: 'off',
    value: state.meta.syncPassphrase || ''
  });

  const btnTogglePass = el('button', {
    type: 'button',
    className: 'btn btn-ghost btn-sm',
    text: "KO'RISH",
    onClick: () => {
      const hidden = passphraseInput.type === 'password';
      passphraseInput.type = hidden ? 'text' : 'password';
      btnTogglePass.textContent = hidden ? 'YASHIRISH' : "KO'RISH";
    }
  });

  const isConnected = Boolean(state.meta.authState && state.meta.authState.accessToken);
  const lastSyncStr = state.meta.lastSyncedAt
    ? new Date(state.meta.lastSyncedAt).toLocaleString('uz-UZ')
    : 'Hali sinxronlanmagan';

  // Markdown one-time import state
  let parsedPreview = null;
  const mdTextarea = el('textarea', {
    className: 'form-textarea is-mono',
    placeholder:
      '## Chirchiq tumani\n### Post-1\nJoylashuv: Shimoliy post\nKoordinata: 41.311081, 69.240562\n- Kamera-1: 192.168.1.10\n- Kamera-2: 192.168.1.11'
  });
  const mdPreviewBox = el('p', { className: 'form-help', text: 'Fayl tanlang yoki matn joylashtiring.' });
  const btnConfirmImport = el('button', {
    type: 'button',
    className: 'btn btn-primary btn-sm hidden',
    text: 'BAZAGA IMPORT QILISH',
    onClick: async () => {
      if (!parsedPreview || parsedPreview.posts.length === 0) return;
      const res = await importParsedInventory(parsedPreview);
      closeModal();
      await reloadState();
      showToast(`Import tugadi (+${res.addedCount} yozuv)`);
    }
  });

  function runPreview() {
    parsedPreview = parseMarkdownInventory(mdTextarea.value);
    const warnText = parsedPreview.warnings.length ? ` | Diqqat: ${parsedPreview.warnings.join(' ')}` : '';
    mdPreviewBox.textContent = `Topildi: ${parsedPreview.districts.length} tuman, ${parsedPreview.posts.length} post, ${parsedPreview.devices.length} qurilma.${warnText}`;
    btnConfirmImport.classList.toggle('hidden', parsedPreview.posts.length === 0);
  }

  const mdFileInput = el('input', {
    type: 'file',
    accept: '.md,.txt,text/markdown,text/plain',
    className: 'form-input',
    onChange: async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      mdTextarea.value = await file.text();
      runPreview();
    }
  });

  const container = el(
    'div',
    { className: 'form-grid' },
    // Telemetry card
    el(
      'section',
      { className: 'settings-card' },
      el('h3', { className: 'settings-card-title', text: 'TIZIM TELEMETRIYASI' }),
      el(
        'div',
        { className: 'telemetry-grid' },
        el('div', { className: 'telemetry-box' },
          el('span', { className: 'telemetry-val', text: counts.districts }),
          el('span', { className: 'telemetry-lbl', text: 'TUMANLAR' })
        ),
        el('div', { className: 'telemetry-box' },
          el('span', { className: 'telemetry-val', text: counts.posts }),
          el('span', { className: 'telemetry-lbl', text: 'POSTLAR' })
        ),
        el('div', { className: 'telemetry-box' },
          el('span', { className: 'telemetry-val', text: counts.devices }),
          el('span', { className: 'telemetry-lbl', text: 'QURILMALAR' })
        ),
        el('div', { className: 'telemetry-box' },
          el('span', { className: 'telemetry-val', text: state.meta.pendingChanges || 0 }),
          el('span', { className: 'telemetry-lbl', text: "KUTILAYOTGAN O'ZGARISH" })
        )
      ),
      el('p', { className: 'form-help', text: `Oxirgi sinxronizatsiya: ${lastSyncStr}` })
    ),

    // OneDrive config card
    el(
      'section',
      { className: 'settings-card' },
      el('h3', { className: 'settings-card-title', text: 'ONEDRIVE SYNC (AES-256-GCM SHIFRLANGAN)' }),
      iosStandaloneNotice,
      el(
        'div',
        { className: 'form-field' },
        el('label', { className: 'form-label', text: 'Azure Redirect URI (SPA platforma uchun)' }),
        el(
          'div',
          { className: 'inline-copy-row' },
          redirectInput,
          el('button', {
            type: 'button',
            className: 'btn btn-copy btn-sm',
            text: 'COPY',
            onClick: () => copyText(redirectUri, 'Redirect URI')
          })
        )
      ),
      el(
        'div',
        { className: 'form-field' },
        el('label', { className: 'form-label', text: 'Azure Application (Client) ID' }),
        clientIdInput,
        el('p', {
          className: 'form-help',
          text: "Azure Portal (Microsoft Entra ID) -> App registrations -> Single-page application (SPA) dan olingan Client ID ni kiriting."
        })
      ),
      el(
        'div',
        { className: 'command-actions' },
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          text: 'CLIENT ID SAQLASH',
          onClick: async () => {
            const val = clientIdInput.value.trim();
            if (val && !isValidClientId(val)) {
              showToast("Client ID UUID formatida bo'lishi kerak", 'error');
              return;
            }
            await setMeta('clientId', val);
            state.meta.clientId = val;
            showToast('Client ID saqlandi');
          }
        }),
        isConnected
          ? el('button', {
              type: 'button',
              className: 'btn btn-danger btn-sm',
              text: 'ONEDRIVE CHIQISH',
              onClick: async () => {
                await disconnectOneDrive();
                await reloadState();
                closeModal();
                showToast('OneDrive ulanishi uzildi', 'warn');
              }
            })
          : el('button', {
              type: 'button',
              className: 'btn btn-update btn-sm',
              text: 'ONEDRIVE ULANISH',
              onClick: async () => {
                const val = clientIdInput.value.trim();
                if (!isValidClientId(val)) {
                  showToast('Avval to‘g‘ri Azure Client ID kiriting', 'error');
                  return;
                }
                await setMeta('clientId', val);
                state.meta.clientId = val;
                try {
                  await startOAuthLogin(val, { autoSync: true });
                } catch (err) {
                  showToast(err.message, 'error');
                }
              }
            })
      ),
      el(
        'div',
        { className: 'form-field' },
        el('label', { className: 'form-label', text: 'Shifrlash kaliti (AES-256-GCM)' }),
        el(
          'div',
          { className: 'inline-copy-row' },
          passphraseInput,
          btnTogglePass,
          el('button', {
            type: 'button',
            className: 'btn btn-copy btn-sm',
            text: 'COPY',
            onClick: () => copyText(passphraseInput.value, 'Shifrlash kaliti')
          })
        ),
        el(
          'div',
          { className: 'command-actions' },
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: 'KALITNI SAQLASH',
            onClick: async () => {
              const pass = passphraseInput.value.trim();
              if (!isValidPassphrase(pass)) {
                showToast("Shifrlash kaliti kamida 8 ta belgidan iborat bo'lishi kerak", 'error');
                return;
              }
              await setMeta('syncPassphrase', pass);
              state.meta.syncPassphrase = pass;
              showToast('Shifrlash kaliti saqlandi');
            }
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            text: 'YANGI KALIT YARATISH',
            onClick: () => {
              const generated = generateStrongPassphrase();
              passphraseInput.value = generated;
              passphraseInput.type = 'text';
              btnTogglePass.textContent = 'YASHIRISH';
              showToast('Yangi kuchli kalit yaratildi — saqlab qo‘ying!', 'warn');
            }
          })
        ),
        el('p', {
          className: 'form-help',
          text: "Ma'lumotlar OneDrive'ga yuborilishidan oldin shu kalit bilan AES-256-GCM shifrlanadi. Kalit GitHub va OneDrive'ga chiqmaydi — Ubuntu va iPhone'da bir xil kalitni kiriting va zaxirada saqlang."
        })
      ),
      el('p', {
        className: 'form-help',
        text: `Ulanish holati: ${isConnected ? 'ULANGAN (AppFolder ruxsati faol)' : 'Ulanmagan'} | Shifrlash: ${isValidPassphrase(state.meta.syncPassphrase) ? 'FAOL (AES-256-GCM)' : 'KALIT KIRITILMAGAN'}`
      })
    ),

    // One-time Markdown Import card
    el(
      'section',
      { className: 'settings-card' },
      el('h3', { className: 'settings-card-title', text: 'BIR MARTALIK .MD IMPORT' }),
      el('p', {
        className: 'form-help',
        text: 'Mavjud Markdown ro‘yxatingizni bir marta import qiling. Keyin barcha o‘zgarishlar offline saqlanadi va UPDATE orqali sinxronlanadi.'
      }),
      mdFileInput,
      mdTextarea,
      mdPreviewBox,
      el(
        'div',
        { className: 'command-actions' },
        el('button', {
          type: 'button',
          className: 'btn btn-ghost btn-sm',
          text: 'TAHLIL QILISH (PREVIEW)',
          onClick: runPreview
        }),
        btnConfirmImport
      )
    )
  );

  openModal('SOZLAMALAR // TIZIM', container);
}

/* ---------------- Sync Action (UPDATE) ---------------- */

async function handleUpdateSync() {
  if (state.isSyncing) return;

  await flushPendingNotes();

  if (!navigator.onLine) {
    showToast("Internet yo'q — o'zgarishlar qurilmada saqlangan", 'warn');
    return;
  }

  const clientId = (state.meta.clientId || '').trim();
  if (!isValidClientId(clientId)) {
    showToast('Avval Sozlamalarda Azure Client ID ni kiriting', 'warn');
    openSettingsModal();
    return;
  }

  const passphrase = (state.meta.syncPassphrase || '').trim();
  if (!isValidPassphrase(passphrase)) {
    showToast('Avval Sozlamalarda shifrlash kalitini kiriting', 'warn');
    openSettingsModal();
    return;
  }

  state.isSyncing = true;
  updateHeaderStatus();

  try {
    const result = await syncWithOneDrive(clientId, passphrase);
    await reloadState();
    if (result.migratedFromPlaintext) {
      showToast(
        `[ ENCRYPTED & SYNCED ✓ ] Eski fayl shifrlandi (${result.activeCounts.districts} tuman, ${result.activeCounts.posts} post)`
      );
    } else {
      showToast(
        result.hadConcurrentLocalEdits
          ? `[ SYNC COMPLETE ✓ ] Yangi tahrirlar saqlandi (${result.activeCounts.districts} tuman, ${result.activeCounts.posts} post)`
          : `[ SYNC COMPLETE ✓ ] ${result.activeCounts.districts} tuman, ${result.activeCounts.posts} post`
      );
    }
  } catch (err) {
    if (err instanceof AuthRequiredError) {
      showToast('OneDrive hisobiga kirish ochilmoqda...', 'warn');
      try {
        await startOAuthLogin(clientId, { autoSync: true });
      } catch (authErr) {
        showToast(authErr.message, 'error');
      }
    } else {
      showToast(err.message || 'Sinxronizatsiya xatosi', 'error');
    }
  } finally {
    state.isSyncing = false;
    updateHeaderStatus();
  }
}

/* ---------------- Event Listeners & Boot ---------------- */

dom.btnHome.addEventListener('click', async () => {
  await flushPendingNotes();
  state.view = 'districts';
  state.selectedDistrictId = null;
  state.selectedPostId = null;
  renderAll();
});

dom.btnBack.addEventListener('click', async () => {
  await flushPendingNotes();
  if (state.view === 'devices') {
    state.view = 'posts';
    state.selectedPostId = null;
  } else if (state.view === 'posts') {
    state.view = 'districts';
    state.selectedDistrictId = null;
  }
  renderAll();
});

dom.btnUpdate.addEventListener('click', handleUpdateSync);
dom.btnSettings.addEventListener('click', async () => {
  await flushPendingNotes();
  openSettingsModal();
});
dom.btnModalClose.addEventListener('click', closeModal);
dom.modalBackdrop.addEventListener('click', (e) => {
  if (e.target === dom.modalBackdrop) {
    closeModal();
  }
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !dom.modalBackdrop.classList.contains('hidden')) {
    closeModal();
  }
});

window.addEventListener('online', updateHeaderStatus);
window.addEventListener('offline', updateHeaderStatus);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    flushPendingNotes().catch(() => {});
  }
});
window.addEventListener('pagehide', () => {
  flushPendingNotes().catch(() => {});
});

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    window.location.reload();
  });
  try {
    const reg = await navigator.serviceWorker.register('./sw.js', {
      scope: './',
      updateViaCache: 'none'
    });
    if (navigator.onLine) {
      reg.update().catch(() => {});
    }
  } catch {
    // Service worker registration failed (e.g. non-secure context)
  }
}

async function initApp() {
  await registerServiceWorker();

  let oauthResult = { handled: false };
  try {
    oauthResult = await handleOAuthCallbackIfPresent();
  } catch (err) {
    showToast(err.message || 'OneDrive ulanish xatosi', 'error');
  }

  await reloadState();

  if (oauthResult.handled) {
    showToast('OneDrive muvaffaqiyatli ulandi');
    if (oauthResult.autoSync && navigator.onLine) {
      await handleUpdateSync();
    }
  }
}

initApp();
