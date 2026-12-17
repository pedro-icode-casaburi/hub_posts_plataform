/**
 * HUB_POSTS_ICODE — Main Front-End Controller
 */

import { PLATFORMS, VIDEO_STATUSES } from './config/security.js';
import {
  closeModal,
  showApiConfigModal,
  showPlatformCredentialsModal,
  showScheduleModal,
  showSecurityAuditModal,
  showVideoFormModal,
} from './components/modals.js';
import { apiClient } from './services/apiClient.js';
import { mockBackend } from './services/mockBackend.js';
import { videoService } from './services/videoService.js';
import { el } from './utils/sanitize.js';

const state = {
  videos: [],
  platforms: [],
  auditLogs: [],
  selectedIds: new Set(),
  statusFilter: 'all',
  platformFilter: 'all',
  searchQuery: '',
};

function notify(message, tone = 'info') {
  const container = document.getElementById('toastContainer');
  const toast = el('div', { className: `toast toast-${tone}`, text: message });
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3600);
}

function recordAudit(entry) {
  state.auditLogs.unshift(entry);
  if (state.auditLogs.length > 100) state.auditLogs.pop();
  const badge = document.getElementById('auditCountBadge');
  if (badge) badge.textContent = String(state.auditLogs.length);
}

apiClient.onAudit(recordAudit);
mockBackend.setAuditCallback(recordAudit);

function formatDuration(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = String(s % 60).padStart(2, '0');
  return `${m}:${rem}`;
}

const DAY_LABELS = {
  mon: 'Seg',
  tue: 'Ter',
  wed: 'Qua',
  thu: 'Qui',
  fri: 'Sex',
  sat: 'Sáb',
  sun: 'Dom',
};

function formatSchedule(iso, tz, rule = null) {
  if (rule?.date && rule?.windowStart) {
    return {
      primary: `${rule.date.split('-').reverse().join('/')} • ${rule.windowStart}–${rule.windowEnd || ''}`,
      sub: tz || 'Local',
    };
  }
  if (rule?.days?.length && rule?.windowStart) {
    const daysText = rule.days.map((d) => DAY_LABELS[d] || d).join(', ');
    return {
      primary: `${daysText} • ${rule.windowStart}–${rule.windowEnd || ''}`,
      sub: iso
        ? `Próx: ${new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
        : tz || 'Local',
    };
  }
  if (!iso) return { primary: 'Não agendado', sub: 'Rascunho' };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { primary: 'Data inválida', sub: '' };
  return {
    primary: d.toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }),
    sub: tz || 'Local',
  };
}

function getFilteredVideos() {
  const q = state.searchQuery.trim().toLowerCase();
  return state.videos.filter((v) => {
    if (state.statusFilter !== 'all' && v.status !== state.statusFilter) return false;
    if (state.platformFilter !== 'all') {
      const p = v.platforms?.[state.platformFilter];
      if (!p || !p.enabled) return false;
    }
    if (q) {
      const hay = `${v.title} ${v.caption} ${(v.hashtags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderApiModeBadge() {
  const dot = document.getElementById('apiModeDot');
  const label = document.getElementById('apiModeLabel');
  if (videoService.isLive()) {
    dot.className = 'status-dot dot-green';
    label.textContent = 'Live Back-End API';
  } else {
    dot.className = 'status-dot dot-amber';
    label.textContent = 'Sandbox API';
  }
}

function renderPlatforms() {
  const container = document.getElementById('platformsContainer');
  const cards = state.platforms.map((p) => {
    const spec = PLATFORMS[p.id];
    return el('div', { className: 'platform-card' }, [
      el('div', { className: 'platform-card-top' }, [
        el('span', { className: 'platform-name', text: spec?.name || p.name }),
        el('span', {
          className: `badge ${p.connected ? 'badge-success' : 'badge-danger'}`,
          text: p.connected ? 'Conectado' : 'Desconectado',
        }),
      ]),
      el('div', { className: 'platform-handle', text: p.handle || '@conta' }),
      el('div', { className: 'platform-card-foot' }, [
        el('span', { className: 'muted-text', text: p.tokenHealth || 'OAuth2 + PKCE' }),
        el('div', { className: 'row-actions' }, [
          el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-xs',
            text: 'Verificar',
            onClick: async () => {
              try {
                const res = await videoService.verifyPlatform(p.id);
                recordAudit({
                  id: crypto.randomUUID().slice(0, 8),
                  timestamp: new Date().toISOString(),
                  method: 'VERIFY',
                  path: `/platforms/${p.id}`,
                  status: res.connected ? 200 : 401,
                  durationMs: 0,
                  detail: res.tokenHealth,
                  mode: 'LIVE',
                });
                notify(
                  res.connected
                    ? `${spec?.name || p.id}: ${res.tokenHealth} (${res.handle})`
                    : `${spec?.name || p.id}: ${res.tokenHealth}`,
                  res.connected ? 'success' : 'info'
                );
                await loadAll();
              } catch (err) {
                recordAudit({
                  id: crypto.randomUUID().slice(0, 8),
                  timestamp: new Date().toISOString(),
                  method: 'VERIFY',
                  path: `/platforms/${p.id}`,
                  status: err.status || 400,
                  durationMs: 0,
                  detail: err.message,
                  mode: 'ERRO',
                });
                notify(err.message, 'danger');
              }
            },
          }),
          el('button', {
            type: 'button',
            className: `btn btn-xs ${p.connected ? 'btn-danger' : 'btn-primary'}`,
            text: p.connected ? 'Desconectar' : 'Conectar OAuth',
            onClick: async () => {
              try {
                if (p.connected) {
                  await videoService.disconnectPlatform(p.id);
                  recordAudit({
                    id: crypto.randomUUID().slice(0, 8),
                    timestamp: new Date().toISOString(),
                    method: 'DISCONNECT',
                    path: `/platforms/${p.id}`,
                    status: 200,
                    durationMs: 0,
                    detail: 'Conta desconectada e token removido do Vault.',
                    mode: 'LIVE',
                  });
                  notify(`${spec?.name || p.id} desconectado.`, 'info');
                } else {
                  recordAudit({
                    id: crypto.randomUUID().slice(0, 8),
                    timestamp: new Date().toISOString(),
                    method: 'OAUTH_INIT',
                    path: `/platforms/${p.id}`,
                    status: 200,
                    durationMs: 0,
                    detail: 'Iniciando fluxo OAuth 2.0 + PKCE oficial...',
                    mode: 'LIVE',
                  });
                  await videoService.initiatePlatformOAuth(p.id);
                  notify(`${spec?.name || p.id} conectado via OAuth 2.0!`, 'success');
                }
                await loadAll();
              } catch (err) {
                recordAudit({
                  id: crypto.randomUUID().slice(0, 8),
                  timestamp: new Date().toISOString(),
                  method: 'OAUTH_ERR',
                  path: `/platforms/${p.id}`,
                  status: err.status || 400,
                  durationMs: 0,
                  detail: err.message,
                  mode: 'ERRO',
                });
                if (err.code === 'OAUTH_NOT_CONFIGURED') {
                  showPlatformCredentialsModal({
                    platformId: p.id,
                    redirectUri: p.redirectUri,
                    onSaved: loadAll,
                    notify,
                  });
                } else {
                  notify(err.message, 'danger');
                }
              }
            },
          }),
        ]),
      ]),
    ]);
  });
  container.replaceChildren(...cards);
}

function renderKpis() {
  const container = document.getElementById('kpiContainer');
  const realVideos = state.videos.filter((v) => !v.isExample);
  const total = realVideos.length;
  const scheduled = realVideos.filter((v) => v.status === 'scheduled').length;
  const published = realVideos.filter((v) => v.status === 'published').length;
  const failed = realVideos.filter((v) => v.status === 'failed' || v.status === 'syncing').length;

  const boxes = [
    { label: 'Vídeos Curtos', value: total },
    { label: 'Agendados', value: scheduled },
    { label: 'Publicados', value: published },
    { label: 'Sync / Falhas', value: failed },
  ].map((k) =>
    el('div', { className: 'kpi-box' }, [
      el('div', { className: 'kpi-value', text: String(k.value) }),
      el('div', { className: 'kpi-label', text: k.label }),
    ])
  );
  container.replaceChildren(...boxes);
}

function renderStatusFilters() {
  const container = document.getElementById('statusFilters');
  const items = [
    { id: 'all', label: 'Todos' },
    ...Object.values(VIDEO_STATUSES),
  ];

  const pills = items.map((item) =>
    el('button', {
      type: 'button',
      className: `filter-pill ${state.statusFilter === item.id ? 'active' : ''}`,
      text: item.label,
      onClick: () => {
        state.statusFilter = item.id;
        renderStatusFilters();
        renderVideoRows();
      },
    })
  );
  container.replaceChildren(...pills);
}

function updateBulkBar(filtered) {
  const bulkBar = document.getElementById('bulkBar');
  const label = document.getElementById('bulkCountLabel');
  const selectAll = document.getElementById('selectAllCheckbox');

  const count = state.selectedIds.size;
  if (count > 0) {
    bulkBar.classList.remove('hidden');
    label.textContent = `${count} vídeo(s) selecionado(s)`;
  } else {
    bulkBar.classList.add('hidden');
  }

  selectAll.checked = filtered.length > 0 && filtered.every((v) => state.selectedIds.has(v.id));
}

function renderPlatformSyncPills(video) {
  const items = [];
  for (const [pId, spec] of Object.entries(PLATFORMS)) {
    const pState = video.platforms?.[pId];
    if (!pState || !pState.enabled) continue;

    const statusInfo = VIDEO_STATUSES[pState.syncStatus] || { label: pState.syncStatus, tone: 'neutral' };
    items.push(
      el('div', { className: 'platform-sync-item' }, [
        el('span', { text: spec.shortName }),
        el('span', {
          className: `badge badge-${statusInfo.tone}`,
          text: pState.error ? 'Erro 401' : statusInfo.label,
          title: pState.error || pState.remoteId || '',
        }),
      ])
    );
  }
  return el('div', { className: 'platform-sync-list' }, items);
}

function renderVideoRows() {
  const container = document.getElementById('videoRowsContainer');
  const filtered = getFilteredVideos();
  updateBulkBar(filtered);

  if (filtered.length === 0) {
    container.replaceChildren(
      el('div', {
        className: 'empty-state',
        text: 'Nenhum vídeo curto na fila. Clique em "+ Novo Vídeo Curto" para enviar e agendar.',
      })
    );
    return;
  }

  const rows = filtered.map((video) => {
    const isExample = Boolean(video.isExample || video.readOnly);
    const statusMeta = isExample
      ? { label: 'Exemplo (Somente Leitura)', tone: 'info' }
      : VIDEO_STATUSES[video.status] || VIDEO_STATUSES.draft;
    const sched = formatSchedule(video.scheduledAt, video.timezone, video.scheduleRule);

    const checkbox = isExample
      ? el('span', { className: 'muted-text', text: '—', title: 'Exemplo didático não selecionável' })
      : el('input', {
          type: 'checkbox',
          checked: state.selectedIds.has(video.id),
          'aria-label': `Selecionar ${video.title}`,
          onChange: () => {
            if (checkbox.checked) state.selectedIds.add(video.id);
            else state.selectedIds.delete(video.id);
            updateBulkBar(filtered);
          },
        });

    const thumb = el('div', { className: 'thumb-916' }, [
      el('span', { className: 'thumb-ratio', text: video.aspectRatio || '9:16' }),
      el('span', { className: 'thumb-duration', text: formatDuration(video.durationSec) }),
    ]);
    thumb.style.background = video.thumbnailColor || 'linear-gradient(135deg, #0ea5e9, #6366f1)';

    const hashtags = (video.hashtags || [])
      .slice(0, 4)
      .map((tag) => el('span', { className: 'hashtag-chip', text: tag }));

    const infoCol = el('div', {}, [
      el('div', { className: 'video-info-title', text: video.title }),
      el('div', { className: 'video-info-caption', text: video.caption }),
      el('div', { className: 'video-meta-line' }, [
        el('span', { className: 'viral-score', text: `Viral ${video.viralScore || 85}/100` }),
        ...hashtags,
      ]),
    ]);

    const scheduleCol = el('div', { className: 'schedule-cell' }, [
      el('div', { className: 'schedule-date', text: sched.primary }),
      el('div', { className: 'schedule-tz', text: sched.sub }),
    ]);

    const statusCol = el('div', {}, [
      el('span', { className: `badge badge-${statusMeta.tone}`, text: statusMeta.label }),
    ]);

    const actionsCol = isExample
      ? el('div', { className: 'row-actions' }, [
          el('span', {
            className: 'badge badge-neutral',
            text: 'Somente Visualização',
            title: 'Item exemplar didático. Crie um novo vídeo em "+ Novo Vídeo Curto" para editar ou agendar.',
          }),
        ])
      : el('div', { className: 'row-actions' }, [
      video.status !== 'published'
        ? el('button', {
            type: 'button',
            className: 'btn btn-primary btn-xs',
            text: 'Publicar',
            onClick: async () => {
              try {
                await videoService.publishNow(video.id);
                notify(`"${video.title}" publicado e sincronizado!`, 'success');
                await loadAll();
              } catch (err) {
                notify(err.message, 'danger');
              }
            },
          })
        : el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-xs',
            text: 'Sync',
            onClick: async () => {
              try {
                await videoService.syncVideo(video.id);
                notify('Status sincronizado com as plataformas.', 'success');
                await loadAll();
              } catch (err) {
                notify(err.message, 'danger');
              }
            },
          }),
      el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-xs',
        text: 'Agendar',
        onClick: () =>
          showScheduleModal({
            title: 'Agendar Vídeo Curto',
            video,
            initialIso: video.scheduledAt,
            onConfirm: async (schedPayload) => {
              await videoService.scheduleVideo(video.id, schedPayload);
              notify('Agendamento, título e escala semanal salvos.', 'success');
              await loadAll();
            },
          }),
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-xs',
        text: 'Editar',
        onClick: () => showVideoFormModal({ video, onSaved: loadAll, notify }),
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-danger btn-xs',
        text: 'Excluir',
        onClick: async () => {
          await videoService.deleteVideo(video.id);
          state.selectedIds.delete(video.id);
          notify('Vídeo removido da fila.', 'info');
          await loadAll();
        },
      }),
    ]);

    return el('div', { className: 'video-row', role: 'listitem' }, [
      el('div', {}, [checkbox]),
      el('div', {}, [thumb]),
      infoCol,
      renderPlatformSyncPills(video),
      scheduleCol,
      statusCol,
      actionsCol,
    ]);
  });

  container.replaceChildren(...rows);
}

async function loadAll() {
  try {
    if (videoService.isLive() && !apiClient.hasCsrfToken()) {
      await videoService.checkHealth();
    }
    const [videos, platforms] = await Promise.all([
      videoService.listVideos(),
      videoService.listPlatforms(),
    ]);
    state.videos = Array.isArray(videos) ? videos : [];
    state.platforms = Array.isArray(platforms) ? platforms : [];
    document.getElementById('lastRefreshLabel').textContent =
      `Atualizado às ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
    renderApiModeBadge();
    renderPlatforms();
    renderKpis();
    renderStatusFilters();
    renderVideoRows();
  } catch (err) {
    recordAudit({
      id: crypto.randomUUID().slice(0, 8),
      timestamp: new Date().toISOString(),
      method: 'BACKEND',
      path: '/v1/health',
      status: 0,
      durationMs: 0,
      detail: err.message,
      mode: 'OFFLINE',
    });
    // Exibe apenas o 1 item exemplar didático e contas desconectadas (zero seed data)
    state.videos = await mockBackend.listVideos();
    state.platforms = await mockBackend.listPlatforms();
    renderApiModeBadge();
    renderPlatforms();
    renderKpis();
    renderStatusFilters();
    renderVideoRows();
    notify(`Back-End Live indisponível (${err.message}). Exibindo apenas exemplo didático.`, 'info');
  }
}

function wireEvents() {
  document.getElementById('btnNewVideo').addEventListener('click', () => {
    showVideoFormModal({ onSaved: loadAll, notify });
  });

  document.getElementById('btnApiConfig').addEventListener('click', () => {
    showApiConfigModal({ onModeChanged: loadAll, notify });
  });

  document.getElementById('btnSecurityPanel').addEventListener('click', () => {
    showSecurityAuditModal({ auditLogs: state.auditLogs });
  });

  document.getElementById('btnRefresh').addEventListener('click', async () => {
    if (videoService.isLive()) {
      try {
        await videoService.syncSupabase();
      } catch {
        // Ignore if Supabase not yet configured
      }
    }
    await loadAll();
  });

  document.getElementById('searchInput').addEventListener('input', (e) => {
    state.searchQuery = e.target.value || '';
    renderVideoRows();
  });

  document.getElementById('platformFilter').addEventListener('change', (e) => {
    state.platformFilter = e.target.value;
    renderVideoRows();
  });

  document.getElementById('selectAllCheckbox').addEventListener('change', (e) => {
    const filtered = getFilteredVideos();
    if (e.target.checked) {
      filtered.forEach((v) => state.selectedIds.add(v.id));
    } else {
      filtered.forEach((v) => state.selectedIds.delete(v.id));
    }
    renderVideoRows();
  });

  document.getElementById('btnBulkSchedule').addEventListener('click', () => {
    const ids = [...state.selectedIds];
    if (ids.length === 0) return;
    showScheduleModal({
      title: 'Agendamento em Lote',
      count: ids.length,
      onConfirm: async (schedPayload) => {
        await Promise.all(ids.map((id) => videoService.scheduleVideo(id, schedPayload)));
        state.selectedIds.clear();
        notify(`${ids.length} vídeo(s) agendado(s) em lote.`, 'success');
        await loadAll();
      },
    });
  });

  document.getElementById('btnBulkSync').addEventListener('click', async () => {
    const ids = [...state.selectedIds];
    if (ids.length === 0) return;
    await Promise.all(ids.map((id) => videoService.syncVideo(id)));
    state.selectedIds.clear();
    notify(`${ids.length} vídeo(s) sincronizado(s).`, 'success');
    await loadAll();
  });

  document.getElementById('btnBulkDelete').addEventListener('click', async () => {
    const ids = [...state.selectedIds];
    if (ids.length === 0) return;
    await Promise.all(ids.map((id) => videoService.deleteVideo(id)));
    state.selectedIds.clear();
    notify(`${ids.length} vídeo(s) excluído(s).`, 'info');
    await loadAll();
  });

  document.getElementById('modalBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modalBackdrop') closeModal();
  });
}

wireEvents();
loadAll();
