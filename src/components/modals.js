/**
 * HUB_POSTS_ICODE — Secure Modal Views (Zero-XSS DOM Builder)
 */

import { PLATFORMS, SECURITY_POLICY } from '../config/security.js';
import { apiClient } from '../services/apiClient.js';
import { videoService } from '../services/videoService.js';
import { el } from '../utils/sanitize.js';
import {
  inspectVideoMagicBytes,
  probeVideoMetadata,
  sanitizeHashtags,
  validateApiBaseUrl,
  validateShortVideoPayload,
} from '../utils/validators.js';

function openModal(contentNode) {
  const backdrop = document.getElementById('modalBackdrop');
  const container = document.getElementById('modalContent');
  container.replaceChildren(contentNode);
  backdrop.classList.remove('hidden');
}

export function closeModal() {
  const backdrop = document.getElementById('modalBackdrop');
  const container = document.getElementById('modalContent');
  backdrop.classList.add('hidden');
  container.replaceChildren();
}

function modalHeader(titleText) {
  return el('div', { className: 'modal-header' }, [
    el('h3', { text: titleText }),
    el('button', {
      type: 'button',
      className: 'btn btn-ghost btn-xs',
      text: 'Fechar',
      onClick: closeModal,
    }),
  ]);
}

function toLocalDatetimeValue(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toLocalDateInputValue(isoString) {
  const d = isoString ? new Date(isoString) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function requiredLabel(text) {
  return el('span', {}, [text, el('span', { className: 'required-star', text: '*' })]);
}

function focusInvalidField(errorBox, message, targetEl) {
  errorBox.textContent = message;
  errorBox.classList.remove('hidden');
  errorBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (targetEl && typeof targetEl.focus === 'function') {
    targetEl.classList.add('input-error');
    targetEl.focus();
  }
}

const HOUR_SLOTS = Array.from({ length: 24 }, (_, h) => {
  const start = `${String(h).padStart(2, '0')}:00`;
  const end = `${String((h + 1) % 24).padStart(2, '0')}:00`;
  return { value: start, end, label: `${start} - ${end}` };
});

function createSchedulePicker({ initialIso = null, initialSlot = '09:00' } = {}) {
  const todayStr = toLocalDateInputValue(new Date().toISOString());
  const dateInput = el('input', {
    type: 'date',
    className: 'text-input',
    min: todayStr,
    value: initialIso ? toLocalDateInputValue(initialIso) : todayStr,
  });

  const slotSelect = el(
    'select',
    { className: 'select-input' },
    HOUR_SLOTS.map((slot) =>
      el('option', {
        value: slot.value,
        text: `${slot.label} (janela de 1h)`,
        selected: slot.value === initialSlot,
      })
    )
  );

  const node = el('div', { className: 'form-row-2' }, [
    el('label', { className: 'field-label' }, ['Data da Publicação', dateInput]),
    el('label', { className: 'field-label' }, ['Horário (janela de 1h)', slotSelect]),
  ]);

  return {
    node,
    dateInput,
    getValue(tz) {
      if (!dateInput.value) return null;
      const [y, m, d] = dateInput.value.split('-').map(Number);
      const slot = HOUR_SLOTS.find((s) => s.value === slotSelect.value) || HOUR_SLOTS[9];
      const [hh] = slot.value.split(':').map(Number);
      const dt = new Date(y, m - 1, d, hh, 0, 0, 0);
      return {
        scheduledAt: dt.toISOString(),
        scheduleRule: {
          date: dateInput.value,
          windowStart: slot.value,
          windowEnd: slot.end,
          timezone: tz,
        },
      };
    },
  };
}

export function showVideoFormModal({ video = null, onSaved, notify }) {
  const isEdit = Boolean(video);
  const errorBox = el('div', { className: 'form-errors hidden' });
  const fileStatus = el('span', {
    className: 'muted-text',
    text: 'MP4/MOV/WebM vertical (9:16), até 250MB (duração detectada automaticamente).',
  });

  const titleInput = el('input', {
    type: 'text',
    className: 'text-input',
    maxlength: SECURITY_POLICY.MAX_TITLE_LENGTH,
    placeholder: 'Ex: 3 Atalhos de IA em 30 Segundos',
    value: video?.title || '',
  });

  const captionInput = el('textarea', {
    className: 'textarea-input',
    rows: 3,
    maxlength: SECURITY_POLICY.MAX_CAPTION_LENGTH,
    placeholder: 'Legenda otimizada para retenção no Reels, Shorts e TikTok...',
  });
  captionInput.value = video?.caption || '';

  const hashtagsInput = el('input', {
    type: 'text',
    className: 'text-input',
    placeholder: '#viral #shorts #tech',
    value: (video?.hashtags || []).join(' '),
  });

  const videoUrlInput = el('input', {
    type: 'url',
    className: 'text-input',
    readonly: true,
    placeholder: 'Gerada automaticamente após upload no Supabase Storage...',
    value: video?.videoUrl || '',
  });

  const quotaBadge = el('span', {
    className: 'muted-text',
    text: 'Armazenamento Supabase: verificando...',
  });
  if (videoService.isLive()) {
    videoService
      .getStorageUsage()
      .then((u) => {
        quotaBadge.textContent = `Armazenamento Supabase: ${u.usedMb || 0} MB / ${u.limitMb || 850} MB (${u.percentUsed || 0}%)`;
      })
      .catch(() => {
        quotaBadge.textContent = 'Armazenamento Supabase: teto 850 MB (deduplicação SHA-256 ativa)';
      });
  }

  const selectedPlatforms = new Set(
    video
      ? Object.entries(video.platforms || {})
          .filter(([, p]) => p.enabled)
          .map(([id]) => id)
      : ['instagram', 'youtube', 'tiktok']
  );

  let detectedDimensions = { width: 1080, height: 1920 };
  let detectedDuration = Number(video?.durationSec) || 45;
  let uploadedSha256 = video?.mediaSha256 || null;
  let uploadedSizeBytes = video?.mediaSizeBytes || 0;
  let selectedFile = null;

  const fileInput = el('input', {
    type: 'file',
    accept: 'video/mp4,video/quicktime,video/webm',
    onChange: async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;

      if (!SECURITY_POLICY.ALLOWED_VIDEO_MIMES.includes(file.type)) {
        fileStatus.textContent = `MIME bloqueado por segurança: ${file.type || 'desconhecido'}`;
        e.target.value = '';
        return;
      }
      if (file.size > SECURITY_POLICY.MAX_FILE_SIZE_BYTES) {
        fileStatus.textContent = `Arquivo excede ${SECURITY_POLICY.MAX_FILE_SIZE_MB}MB.`;
        e.target.value = '';
        return;
      }

      const validMagic = await inspectVideoMagicBytes(file);
      if (!validMagic) {
        fileStatus.textContent = 'Assinatura binária (magic bytes) inválida para vídeo MP4/MOV/WebM.';
        e.target.value = '';
        return;
      }

      try {
        const meta = await probeVideoMetadata(file);
        selectedFile = file;
        detectedDuration = Math.max(1, meta.duration || 45);
        detectedDimensions = { width: meta.width, height: meta.height };
        const ratio = meta.height > meta.width ? '9:16 Vertical OK' : 'Aviso: Horizontal';
        fileStatus.textContent = `${file.name} • ${detectedDuration}s (auto) • Enviando para Supabase CDN...`;

        if (videoService.isLive()) {
          const up = await videoService.uploadMediaToCdn(file);
          if (up?.cdnUrl) {
            videoUrlInput.value = up.cdnUrl;
            uploadedSha256 = up.sha256;
            uploadedSizeBytes = up.sizeBytes || file.size;
            fileStatus.textContent = up.deduplicated
              ? `${file.name} • ${detectedDuration}s (${ratio}) • Reutilizado sem duplicação no Supabase!`
              : `${file.name} • ${detectedDuration}s (${ratio}) • Upload Supabase CDN concluído!`;
            notify(
              up.deduplicated
                ? 'Vídeo já existente no Supabase: URL CDN reutilizada sem ocupar espaço extra.'
                : 'Vídeo enviado ao Supabase Storage e URL CDN gerada!',
              'success'
            );
          } else if (up?.note) {
            uploadedSha256 = up.sha256 || null;
            uploadedSizeBytes = up.sizeBytes || file.size;
            fileStatus.textContent = `${file.name} • ${detectedDuration}s (${ratio}) • ${up.note}`;
          }
        }
      } catch (err) {
        fileStatus.textContent = err.message;
        notify(err.message, 'danger');
      }
    },
  });

  const sharedPicker = createSchedulePicker({
    initialIso: video?.scheduledAt,
    initialSlot: video?.scheduleRule?.windowStart || '09:00',
  });

  const perPlatformPickers = Object.fromEntries(
    Object.values(PLATFORMS).map((spec) => {
      const pData = video?.platforms?.[spec.id];
      const pRule = pData?.scheduleRule || video?.scheduleRule;
      return [
        spec.id,
        createSchedulePicker({
          initialIso: pData?.scheduledAt || video?.scheduledAt,
          initialSlot: pRule?.windowStart || '09:00',
        }),
      ];
    })
  );

  let useSameSchedule = true;
  const sameScheduleCheck = el('input', {
    type: 'checkbox',
    checked: true,
    onChange: () => {
      useSameSchedule = sameScheduleCheck.checked;
      renderScheduleArea();
    },
  });

  const scheduleArea = el('div', { className: 'form-grid' });

  function renderScheduleArea() {
    if (useSameSchedule) {
      scheduleArea.replaceChildren(
        el('div', { className: 'field-label' }, [
          'Agendamento Único (mesma data e janela de 1h para todas selecionadas)',
          sharedPicker.node,
        ])
      );
      return;
    }

    const blocks = [...selectedPlatforms].map((pId) => {
      const spec = PLATFORMS[pId];
      return el('div', { className: 'file-drop' }, [
        el('strong', { text: `${spec?.name || pId} — Data & Janela de 1h` }),
        perPlatformPickers[pId].node,
      ]);
    });

    if (blocks.length === 0) {
      blocks.push(el('span', { className: 'muted-text', text: 'Selecione ao menos uma plataforma acima.' }));
    }
    scheduleArea.replaceChildren(...blocks);
  }

  const platformChecks = Object.values(PLATFORMS).map((spec) => {
    const cb = el('input', {
      type: 'checkbox',
      checked: selectedPlatforms.has(spec.id),
      onChange: () => {
        if (cb.checked) selectedPlatforms.add(spec.id);
        else selectedPlatforms.delete(spec.id);
        if (!useSameSchedule) renderScheduleArea();
      },
    });
    return el('label', { className: 'platform-toggle' }, [
      cb,
      el('span', { text: `${spec.name} (≤${spec.maxDurationSec}s)` }),
    ]);
  });

  renderScheduleArea();

  const submitBtn = el('button', {
    type: 'submit',
    className: 'btn btn-primary',
    text: isEdit ? 'Salvar Alterações' : 'Adicionar Vídeo Curto',
  });

  const form = el(
    'form',
    {
      className: 'form-grid',
      novalidate: true,
      onSubmit: async (e) => {
        e.preventDefault();
        errorBox.classList.add('hidden');
        errorBox.textContent = '';
        [titleInput, captionInput, sharedPicker.dateInput].forEach((n) => n.classList.remove('input-error'));

        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const platformSchedules = {};
        let primaryScheduledAt = null;
        let primaryRule = null;

        const check = validateShortVideoPayload({
          title: titleInput.value.trim(),
          caption: captionInput.value.trim(),
          hashtags: sanitizeHashtags(hashtagsInput.value),
          durationSec: detectedDuration,
          width: detectedDimensions.width,
          height: detectedDimensions.height,
          platforms: [...selectedPlatforms],
        });

        if (!check.valid) {
          const targetEl =
            check.firstInvalidField === 'title'
              ? titleInput
              : check.firstInvalidField === 'caption'
                ? captionInput
                : null;
          focusInvalidField(errorBox, check.errors[0], targetEl);
          return;
        }

        if (useSameSchedule) {
          const sharedVal = sharedPicker.getValue(tz);
          if (!sharedVal) {
            focusInvalidField(errorBox, 'Informe a data da publicação.', sharedPicker.dateInput);
            return;
          }
          primaryScheduledAt = sharedVal.scheduledAt;
          primaryRule = sharedVal.scheduleRule;
          for (const pId of selectedPlatforms) {
            platformSchedules[pId] = sharedVal;
          }
        } else {
          for (const pId of selectedPlatforms) {
            const pVal = perPlatformPickers[pId].getValue(tz);
            if (!pVal) {
              focusInvalidField(
                errorBox,
                `Informe a data da publicação para ${PLATFORMS[pId]?.name || pId}.`,
                perPlatformPickers[pId].dateInput
              );
              return;
            }
            platformSchedules[pId] = pVal;
            if (!primaryScheduledAt || new Date(pVal.scheduledAt) < new Date(primaryScheduledAt)) {
              primaryScheduledAt = pVal.scheduledAt;
              primaryRule = pVal.scheduleRule;
            }
          }
        }

        const payload = {
          title: titleInput.value.trim(),
          caption: captionInput.value.trim(),
          hashtags: sanitizeHashtags(hashtagsInput.value),
          durationSec: detectedDuration,
          width: detectedDimensions.width,
          height: detectedDimensions.height,
          videoUrl: videoUrlInput.value.trim() || null,
          mediaSha256: uploadedSha256,
          mediaSizeBytes: uploadedSizeBytes,
          platforms: [...selectedPlatforms],
          scheduledAt: primaryScheduledAt,
          scheduleRule: primaryRule,
          platformSchedules,
          timezone: tz,
        };

        if (check.warnings.length > 0) {
          notify(check.warnings[0], 'info');
        }

        submitBtn.disabled = true;
        try {
          let saved;
          if (isEdit) {
            saved = await videoService.updateVideo(video.id, payload);
            if (selectedFile && !videoUrlInput.value.trim() && videoService.isLive()) {
              await videoService.uploadVideoMedia(saved.id, selectedFile);
            }
            notify('Vídeo atualizado com sucesso.', 'success');
          } else {
            saved = await videoService.createVideo(payload);
            if (selectedFile && !videoUrlInput.value.trim() && videoService.isLive()) {
              await videoService.uploadVideoMedia(saved.id, selectedFile);
            }
            notify('Vídeo curto adicionado à fila.', 'success');
          }
          closeModal();
          await onSaved();
        } catch (err) {
          errorBox.textContent = err.message || 'Erro ao salvar vídeo.';
          errorBox.classList.remove('hidden');
        } finally {
          submitBtn.disabled = false;
        }
      },
    },
    [
      errorBox,
      el('div', { className: 'file-drop' }, [
        el('strong', { text: 'Upload de Mídia Curta (Supabase Storage + Magic Bytes)' }),
        fileInput,
        fileStatus,
        quotaBadge,
      ]),
      el('label', { className: 'field-label' }, [
        'URL CDN Gerada (Somente Visualização)',
        videoUrlInput,
      ]),
      el('label', { className: 'field-label' }, [requiredLabel('Título do Vídeo Curto'), titleInput]),
      el('label', { className: 'field-label' }, [requiredLabel('Descrição / Legenda'), captionInput]),
      el('label', { className: 'field-label' }, ['Hashtags (opcional)', hashtagsInput]),
      el('div', { className: 'field-label' }, [
        'Plataformas de Destino (TTK / IG / YT)',
        el('div', { className: 'platform-toggles' }, platformChecks),
      ]),
      el('label', { className: 'platform-toggle' }, [
        sameScheduleCheck,
        el('span', { text: 'Mesma escala (dias e horário) para todas as plataformas (Igualdade)' }),
      ]),
      scheduleArea,
      el('div', { className: 'modal-footer' }, [
        el('button', { type: 'button', className: 'btn btn-ghost', text: 'Cancelar', onClick: closeModal }),
        submitBtn,
      ]),
    ]
  );

  openModal(el('div', {}, [modalHeader(isEdit ? 'Editar Vídeo Curto' : 'Novo Vídeo Curto Viral'), form]));
}

export function showScheduleModal({ title, count = 1, video = null, initialIso = null, onConfirm }) {
  const errorBox = el('div', { className: 'form-errors hidden' });
  const isSingle = count === 1 && Boolean(video);

  const titleInput = el('input', {
    type: 'text',
    className: 'text-input',
    maxlength: SECURITY_POLICY.MAX_TITLE_LENGTH,
    placeholder: 'Título do vídeo curto a ser publicado...',
    value: video?.title || '',
  });

  const captionInput = el('textarea', {
    className: 'textarea-input',
    rows: 3,
    maxlength: SECURITY_POLICY.MAX_CAPTION_LENGTH,
    placeholder: 'Descrição / legenda do vídeo...',
  });
  captionInput.value = video?.caption || '';

  const picker = createSchedulePicker({
    initialIso: initialIso || video?.scheduledAt,
    initialSlot: video?.scheduleRule?.windowStart || '09:00',
  });

  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const form = el(
    'form',
    {
      className: 'form-grid',
      novalidate: true,
      onSubmit: async (e) => {
        e.preventDefault();
        errorBox.classList.add('hidden');
        [titleInput, captionInput, picker.dateInput].forEach((n) => n.classList.remove('input-error'));

        if (isSingle && !titleInput.value.trim()) {
          focusInvalidField(errorBox, 'O título do vídeo é obrigatório.', titleInput);
          return;
        }
        if (isSingle && !captionInput.value.trim()) {
          focusInvalidField(errorBox, 'A descrição / legenda do vídeo é obrigatória.', captionInput);
          return;
        }

        const picked = picker.getValue(tz);
        if (!picked) {
          focusInvalidField(errorBox, 'Selecione a data da publicação.', picker.dateInput);
          return;
        }

        await onConfirm({
          scheduledAt: picked.scheduledAt,
          timezone: tz,
          scheduleRule: picked.scheduleRule,
          ...(isSingle
            ? {
                title: titleInput.value.trim(),
                caption: captionInput.value.trim(),
              }
            : {}),
        });
        closeModal();
      },
    },
    [
      errorBox,
      el('p', {
        className: 'muted-text',
        text: `Agendamento único (1 data e janela de 1h) para ${count} vídeo(s). Fuso: ${tz}.`,
      }),
      ...(isSingle
        ? [
            el('label', { className: 'field-label' }, [requiredLabel('Título do Vídeo'), titleInput]),
            el('label', { className: 'field-label' }, [requiredLabel('Descrição / Legenda'), captionInput]),
          ]
        : []),
      picker.node,
      el('div', { className: 'modal-footer' }, [
        el('button', { type: 'button', className: 'btn btn-ghost', text: 'Cancelar', onClick: closeModal }),
        el('button', { type: 'submit', className: 'btn btn-primary', text: 'Confirmar Agendamento' }),
      ]),
    ]
  );

  openModal(el('div', {}, [modalHeader(title), form]));
}

export function showApiConfigModal({ onModeChanged, notify }) {
  const errorBox = el('div', { className: 'form-errors hidden' });
  const modeSelect = el('select', { className: 'select-input' }, [
    el('option', { value: 'sandbox', text: 'Sandbox Local (Mock API Segura)', selected: !videoService.isLive() }),
    el('option', { value: 'live', text: 'Live Back-End API (REST/HTTPS)', selected: videoService.isLive() }),
  ]);

  const currentBase = apiClient.getBaseUrl();
  const baseUrlInput = el('input', {
    type: 'url',
    className: 'text-input',
    placeholder: 'http://localhost:8081/v1',
    value: currentBase === 'https://api.hubposts.icode.local/v1' ? 'http://localhost:8081/v1' : currentBase,
  });

  const csrfInput = el('input', {
    type: 'password',
    className: 'text-input',
    placeholder: 'Opcional (mantido apenas em memória RAM)',
    autocomplete: 'off',
  });

  const healthResult = el('div', { className: 'muted-text', text: 'Pronto para testar conexão.' });

  const testBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm',
    text: 'Testar /health',
    onClick: async () => {
      errorBox.classList.add('hidden');
      const check = validateApiBaseUrl(baseUrlInput.value);
      if (!check.valid) {
        errorBox.textContent = check.reason;
        errorBox.classList.remove('hidden');
        return;
      }
      apiClient.setBaseUrl(check.normalized);
      if (csrfInput.value.trim()) apiClient.setCsrfToken(csrfInput.value.trim());

      healthResult.textContent = 'Testando endpoint...';
      try {
        const prevMode = videoService.getMode();
        videoService.setMode(modeSelect.value);
        const res = await videoService.checkHealth();
        videoService.setMode(prevMode);
        healthResult.textContent = `Conectado (${res.mode.toUpperCase()}) • Latência: ${res.latencyMs}ms`;
      } catch (err) {
        healthResult.textContent = `Falha: ${err.message}`;
      }
    },
  });

  const ttKey = el('input', { type: 'text', className: 'text-input', placeholder: 'TikTok Client Key' });
  const ttSec = el('input', { type: 'password', className: 'text-input', placeholder: 'TikTok Client Secret', autocomplete: 'off' });
  const ytId = el('input', { type: 'text', className: 'text-input', placeholder: 'Google/YouTube Client ID' });
  const ytSec = el('input', { type: 'password', className: 'text-input', placeholder: 'Google/YouTube Client Secret', autocomplete: 'off' });
  const igId = el('input', { type: 'text', className: 'text-input', placeholder: 'Meta/Instagram App ID' });
  const igSec = el('input', { type: 'password', className: 'text-input', placeholder: 'Meta/Instagram App Secret', autocomplete: 'off' });
  const sbUrl = el('input', {
    type: 'url',
    className: 'text-input',
    placeholder: 'https://mgeyvfzutulxueqfrfzz.supabase.co',
    value: 'https://mgeyvfzutulxueqfrfzz.supabase.co',
  });
  const sbKey = el('input', {
    type: 'password',
    className: 'text-input',
    placeholder: 'Supabase service_role key (nunca salva no browser)',
    autocomplete: 'off',
  });

  const saveOAuthBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm',
    text: 'Salvar Credenciais no Back-End',
    onClick: async () => {
      try {
        await apiClient.request('/config/oauth', {
          method: 'POST',
          body: {
            tiktok: { clientKey: ttKey.value.trim(), clientSecret: ttSec.value.trim() },
            youtube: { clientId: ytId.value.trim(), clientSecret: ytSec.value.trim() },
            instagram: { appId: igId.value.trim(), appSecret: igSec.value.trim() },
            supabase: { url: sbUrl.value.trim(), serviceRoleKey: sbKey.value.trim() },
          },
        });
        notify('Credenciais OAuth e Supabase salvas com segurança no Back-End!', 'success');
        await onModeChanged();
      } catch (err) {
        notify(err.message, 'danger');
      }
    },
  });

  const form = el(
    'form',
    {
      className: 'form-grid',
      onSubmit: async (e) => {
        e.preventDefault();
        errorBox.classList.add('hidden');

        if (modeSelect.value === 'live') {
          const check = validateApiBaseUrl(baseUrlInput.value);
          if (!check.valid) {
            errorBox.textContent = check.reason;
            errorBox.classList.remove('hidden');
            return;
          }
          apiClient.setBaseUrl(check.normalized);
          if (csrfInput.value.trim()) apiClient.setCsrfToken(csrfInput.value.trim());
        }

        videoService.setMode(modeSelect.value);
        if (modeSelect.value === 'live' && !apiClient.hasCsrfToken()) {
          try {
            await videoService.checkHealth();
          } catch (err) {
            notify(`Aviso /health: ${err.message}`, 'info');
          }
        }
        notify(`Modo alterado para ${modeSelect.value === 'live' ? 'Live Back-End API' : 'Sandbox API'}.`, 'success');
        closeModal();
        await onModeChanged();
      },
    },
    [
      errorBox,
      el('label', { className: 'field-label' }, ['Modo de Operação', modeSelect]),
      el('label', { className: 'field-label' }, [
        'Base URL do Back-End (HTTPS obrigatório em produção)',
        baseUrlInput,
      ]),
      el('label', { className: 'field-label' }, [
        'X-CSRF-Token inicial (nunca salvo em localStorage)',
        csrfInput,
      ]),
      el('div', { className: 'platform-card-foot' }, [healthResult, testBtn]),
      el('hr', { style: 'border-color: rgba(148,163,184,0.18); width: 100%;' }),
      el('strong', { text: 'Credenciais OAuth 2.0 das Plataformas (enviadas só ao Back-End)' }),
      el('div', { className: 'form-row-2' }, [ttKey, ttSec]),
      el('div', { className: 'form-row-2' }, [ytId, ytSec]),
      el('div', { className: 'form-row-2' }, [igId, igSec]),
      el('strong', { text: 'Supabase Storage & DB (Projeto hub-posts-icode)' }),
      el('div', { className: 'form-row-2' }, [sbUrl, sbKey]),
      el('div', { className: 'platform-card-foot' }, [
        el('span', { className: 'muted-text', text: 'Redirect URI: http://localhost:8081/oauth/callback' }),
        saveOAuthBtn,
      ]),
      el('div', { className: 'modal-footer' }, [
        el('button', { type: 'button', className: 'btn btn-ghost', text: 'Cancelar', onClick: closeModal }),
        el('button', { type: 'submit', className: 'btn btn-primary', text: 'Aplicar Configuração' }),
      ]),
    ]
  );

  openModal(el('div', {}, [modalHeader('Integração Back-End & API'), form]));
}

const OAUTH_PORTAL_GUIDES = {
  tiktok: {
    title: 'Configurar TikTok Content Posting API',
    portalUrl: 'https://developers.tiktok.com/apps/',
    portalLabel: 'Abrir TikTok Developer Portal',
    keyLabel: 'Client Key',
    secretLabel: 'Client Secret',
    steps: 'Crie um App -> Adicione "Login Kit" e "Content Posting API" -> Em Redirect URI, cadastre exatamente:',
  },
  youtube: {
    title: 'Configurar YouTube Data API v3 (Google Cloud)',
    portalUrl: 'https://console.cloud.google.com/apis/credentials',
    portalLabel: 'Abrir Google Cloud Credentials',
    keyLabel: 'Client ID',
    secretLabel: 'Client Secret',
    steps: 'Ative a YouTube Data API v3 -> Crie Credenciais "ID do cliente OAuth" (Aplicativo da Web) -> Em URIs de redirecionamento autorizados, cadastre:',
  },
  instagram: {
    title: 'Configurar Instagram Graph API (Meta for Developers)',
    portalUrl: 'https://developers.facebook.com/apps/',
    portalLabel: 'Abrir Meta for Developers',
    keyLabel: 'App ID',
    secretLabel: 'App Secret',
    steps: 'Crie um App (Business) -> Adicione "Facebook Login for Business" + "Instagram Graph API" -> Em Valid OAuth Redirect URIs, cadastre:',
  },
};

export function showPlatformCredentialsModal({ platformId, redirectUri, onSaved, notify }) {
  const guide = OAUTH_PORTAL_GUIDES[platformId];
  if (!guide) return;

  const keyInput = el('input', {
    type: 'text',
    className: 'text-input',
    required: true,
    placeholder: `Cole aqui o ${guide.keyLabel}`,
  });
  const secretInput = el('input', {
    type: 'password',
    className: 'text-input',
    required: true,
    autocomplete: 'off',
    placeholder: `Cole aqui o ${guide.secretLabel}`,
  });

  const bodyField =
    platformId === 'tiktok'
      ? () => ({ tiktok: { clientKey: keyInput.value.trim(), clientSecret: secretInput.value.trim() } })
      : platformId === 'youtube'
        ? () => ({ youtube: { clientId: keyInput.value.trim(), clientSecret: secretInput.value.trim() } })
        : () => ({ instagram: { appId: keyInput.value.trim(), appSecret: secretInput.value.trim() } });

  const portalLink = el('a', {
    href: guide.portalUrl,
    target: '_blank',
    rel: 'noopener noreferrer',
    className: 'btn btn-secondary btn-sm',
    text: guide.portalLabel,
  });

  const form = el(
    'form',
    {
      className: 'form-grid',
      onSubmit: async (e) => {
        e.preventDefault();
        try {
          await apiClient.request('/config/oauth', {
            method: 'POST',
            body: bodyField(),
          });
          notify('Credenciais salvas no Back-End! Clique em "Conectar OAuth" para autorizar.', 'success');
          closeModal();
          await onSaved();
        } catch (err) {
          notify(err.message, 'danger');
        }
      },
    },
    [
      el('p', { className: 'muted-text', text: guide.steps }),
      el('code', { className: 'text-input', text: redirectUri || 'http://localhost:8081/oauth/callback' }),
      el('div', {}, [portalLink]),
      el('label', { className: 'field-label' }, [guide.keyLabel, keyInput]),
      el('label', { className: 'field-label' }, [guide.secretLabel, secretInput]),
      el('div', { className: 'modal-footer' }, [
        el('button', { type: 'button', className: 'btn btn-ghost', text: 'Cancelar', onClick: closeModal }),
        el('button', { type: 'submit', className: 'btn btn-primary', text: 'Salvar no Back-End & Liberar OAuth' }),
      ]),
    ]
  );

  openModal(el('div', {}, [modalHeader(guide.title), form]));
}

export async function showSecurityAuditModal({ auditLogs }) {
  const checks = [
    { label: 'Content Security Policy (CSP)', status: 'Ativo (script-src self, sem eval)' },
    { label: 'Proteção XSS no DOM', status: 'Zero innerHTML + Sanitize' },
    { label: 'Sessão & Tokens', status: 'HttpOnly Cookie + CSRF HMAC' },
    { label: 'Vault Criptografado', status: 'AES-256-GCM / AES-256-CBC (Zero Hardcoded)' },
    { label: 'Proteção CDN / Anti-SSRF', status: 'HTTPS obrigatório + Bloqueio IP privado' },
    { label: 'Validação de Mídia', status: 'MIME + Magic Bytes + 9:16' },
  ];

  const persistedContainer = el('div', { className: 'audit-log-list' }, [
    el('div', { className: 'muted-text', text: 'Carregando logs persistidos do Back-End / Supabase...' }),
  ]);

  if (videoService.isLive()) {
    apiClient
      .request('/logs', { method: 'GET', retry: false })
      .then((rows) => {
        if (!Array.isArray(rows) || rows.length === 0) {
          persistedContainer.replaceChildren(
            el('div', { className: 'muted-text', text: 'Nenhum log persistido ainda.' })
          );
          return;
        }
        persistedContainer.replaceChildren(
          ...rows.slice(0, 25).map((r) =>
            el('div', { className: 'audit-item' }, [
              el('span', {
                text: typeof r === 'string' ? r : `${r.event_type} • ${r.method} ${r.path} — ${r.detail || ''}`,
              }),
              el('span', {
                text: typeof r === 'string' ? 'FILE/DB' : `${r.status_code}`,
              }),
            ])
          )
        );
      })
      .catch(() => {
        persistedContainer.replaceChildren(
          el('div', { className: 'muted-text', text: 'Back-End offline: exibindo apenas logs da sessão atual.' })
        );
      });
  } else {
    persistedContainer.replaceChildren(
      el('div', { className: 'muted-text', text: 'Modo Sandbox: sem persistência em banco.' })
    );
  }

  const checkCards = checks.map((c) =>
    el('div', { className: 'sec-check-card' }, [
      el('strong', { text: c.label }),
      el('div', { className: 'muted-text', text: c.status }),
    ])
  );

  const logRows =
    auditLogs.length === 0
      ? [el('div', { className: 'muted-text', text: 'Nenhuma requisição registrada ainda.' })]
      : auditLogs.slice(0, 30).map((entry) =>
          el('div', { className: 'audit-item' }, [
            el('span', {
              text: `${entry.mode} • ${entry.method} ${entry.path}${entry.detail ? ` — ${entry.detail}` : ''}`,
            }),
            el('span', {
              text: `${entry.status} • ${entry.durationMs}ms${entry.idempotencyKey ? ' • Idemp' : ''}`,
            }),
          ])
        );

  openModal(
    el('div', {}, [
      modalHeader('Postura de Cyber-Segurança & Auditoria API'),
      el('div', { className: 'security-grid' }, checkCards),
      el('h4', { text: 'Log Sanitizado da Sessão Atual' }),
      el('div', { className: 'audit-log-list' }, logRows),
      el('h4', { text: 'Logs Persistidos no Back-End / Supabase (audit_logs)' }),
      persistedContainer,
      el('div', { className: 'modal-footer' }, [
        el('button', { type: 'button', className: 'btn btn-primary', text: 'Fechar', onClick: closeModal }),
      ]),
    ])
  );
}
