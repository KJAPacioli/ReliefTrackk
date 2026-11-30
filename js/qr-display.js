(function () {
  var token = sessionStorage.getItem('portalToken');
  if (!token || !/^[0-9a-f]{32}$/.test(token)) { location.href = 'resident-register.html'; return; }
  var portal = null, unsub = null;

  var VSTATUS_LABELS = { none: 'None', indigent: 'Indigent / 4Ps', pwd: 'PWD', senior: 'Senior Citizen', disaster: 'Disaster-Affected' };

  function fmtDate(v) {
    if (!v) return '—';
    return new Date(v).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function formatTime12(t) {
    if (!t) return '';
    var p = t.split(':'), h = parseInt(p[0], 10), ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return h + ':' + p[1] + ' ' + ap;
  }

  function fmtEventDate(d, t) {
    if (!d) return '—';
    var dt = new Date(d + 'T' + (t || '00:00'));
    return dt.toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) + (t ? ' · ' + formatTime12(t) : '');
  }

  function setText(id, t) { var e = document.getElementById(id); if (e) e.textContent = t; }

  // The QR contains ONLY an opaque, unguessable token — rendered ONLY after Admin ID verification & approval.
  var qrBuilt = false;
  function isPortalVerified(r) {
    return !!(r && r.idVerified === true && r.eligible === true && !r.revoked && r.idPhotoStatus !== 'rejected');
  }
  function ensureQrRendered() {
    if (qrBuilt) return;
    var qrcEl = document.getElementById('qrc');
    if (!qrcEl) return;
    qrcEl.innerHTML = '';
    new QRCode(qrcEl, {
      text: 'RT1:' + token, width: 200, height: 200,
      colorDark: '#1a3a0d', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.H
    });
    qrBuilt = true;
  }

  // ── Render 4-Step Pipeline Status Tracker ──
  function renderStepper(r) {
    var step1 = document.getElementById('step1');
    var step2 = document.getElementById('step2');
    var step3 = document.getElementById('step3');
    var step4 = document.getElementById('step4');
    var badge = document.getElementById('stepCurrentBadge');
    var callout = document.getElementById('nextActionCallout');
    var actionTitle = document.getElementById('nextActionTitle');
    var actionText = document.getElementById('nextActionText');

    if (!step1 || !step2 || !step3 || !step4) return;

    // Reset step classes
    [step1, step2, step3, step4].forEach(function (s) {
      s.className = 'stepper-step';
    });

    // Step 1: Registered is always completed
    step1.classList.add('completed');
    step1.querySelector('.stepper-dot').textContent = '[✓]';

    var currentStep = 1;
    callout.className = 'action-callout';

    if (r.revoked) {
      // Household revoked
      step2.classList.add(r.idVerified ? 'completed' : 'active');
      step3.classList.add('revoked');
      step3.querySelector('.stepper-dot').textContent = '[X]';
      step4.querySelector('.stepper-dot').textContent = '4';
      badge.textContent = 'Katayuan: Revoked';
      callout.classList.add('action-danger');
      actionTitle.textContent = 'Paunawa / Notice: Eligibility Revoked';
      actionText.textContent = 'Tinanggal ang inyong eligibility para sa relief distribution (' + (r.eligibilityReason || 'Hindi nakapasa sa pamantayan') + '). Maaaring makipag-ugnayan sa Barangay Hall para sa apela o paglilinaw.';
      return;
    }

    // Step 2: ID Verification
    if (r.idVerified) {
      step2.classList.add('completed');
      step2.querySelector('.stepper-dot').textContent = '[✓]';
    } else {
      step2.classList.add('active');
      step2.querySelector('.stepper-dot').textContent = '2';
      currentStep = 2;
    }

    // Step 3: Approval
    if (r.eligible) {
      step3.classList.add('completed');
      step3.querySelector('.stepper-dot').textContent = '[✓]';
    } else if (r.idVerified) {
      step3.classList.add('active');
      step3.querySelector('.stepper-dot').textContent = '3';
      currentStep = 3;
    } else {
      step3.querySelector('.stepper-dot').textContent = '3';
    }

    // Step 4: Claim
    if (r.lastClaimAt) {
      step4.classList.add('completed');
      step4.querySelector('.stepper-dot').textContent = '[✓]';
      currentStep = 4;
    } else if (r.eligible) {
      step4.classList.add('active');
      step4.querySelector('.stepper-dot').textContent = '4';
      currentStep = 4;
    } else {
      step4.querySelector('.stepper-dot').textContent = '4';
    }

    // Current Action Box messaging
    badge.textContent = 'Hakbang ' + currentStep + ' ng 4';

    if (!r.idVerified) {
      callout.classList.add('action-warn');
      actionTitle.textContent = 'Dapat Gawin Ngayon: Beripikasyon ng ID';
      if (r.idPhotoStatus === 'pending') {
        actionText.textContent = 'Naisumite na ang litrato ng inyong ID (' + (r.idType || 'Valid ID') + '). Kasalukuyang sinusuri ito ng Barangay Admin. Maaari ring dalhin ang orihinal na ID sa Barangay Hall kung nais ng agarang beripikasyon.';
      } else if (r.idPhotoStatus === 'rejected') {
        actionText.textContent = 'Pansin: Hindi tinanggap ang nakaraang ID photo (' + (r.idPhotoRejectReason || 'Malabo ang litrato') + '). Mangyaring kumuha muli ng mas malinaw na litrato sa ibaba o dalhin ang orihinal na ID sa Barangay Hall.';
      } else {
        actionText.textContent = 'Pumunta sa Barangay Hall at dalhin ang inyong orihinal na ' + (r.idType || 'valid ID') + ', o mag-upload ng malinaw na litrato ng ID sa ibaba upang ma-verify ng Admin online.';
      }
    } else if (!r.eligible) {
      callout.classList.add('action-warn');
      actionTitle.textContent = 'Kasalukuyang Lagay: Hinihintay ang Pagsang-ayon';
      actionText.textContent = 'Beripikado na ang inyong ID. Kasalukuyang sinusuri ng pamunuan ng barangay ang inyong household profile batay sa criteria ng relief distribution. Regular na buksan muli ang pahinang ito.';
    } else if (r.lastClaimAt) {
      callout.classList.add('action-success');
      actionTitle.textContent = 'Tagumpay: Huling Ayuda ay Natanggap Na';
      actionText.textContent = 'Matagumpay na naitala ang inyong pagtanggap para sa "' + (r.lastClaimTitle || 'Relief Distribution') + '". Ihanda ang inyong QR code para sa mga susunod na nakatakdang pamamahagi.';
    } else {
      callout.classList.add('action-success');
      actionTitle.textContent = 'Handa Na: Aprubado para sa Relief Distribution';
      actionText.textContent = 'Aprubado ang inyong sambahayan para sa tulong. Ihanda at ipakita ang inyong QR code na ito (sa cellphone o naka-print) sa mga kawani ng barangay sa takdang araw ng pamamahagi.';
    }
  }

  function renderStatus(r) {
    var distEl = document.getElementById('qStatus');
    distEl.innerHTML = r.lastClaimAt
      ? '<span class="sch scd">[✓] Received</span>'
      : '<span class="sch scp">Pending</span>';
    document.getElementById('qDistDate').textContent = r.lastClaimAt ? fmtDate(r.lastClaimAt) + (r.lastClaimTitle ? ' · ' + r.lastClaimTitle : '') : 'Not yet';
  }

  function renderEligibility(r) {
    var box = document.getElementById('eligibilityBox'), status = document.getElementById('eligibilityStatus'), reason = document.getElementById('eligibilityReason');
    status.textContent = '';
    var span = document.createElement('span');
    if (r.revoked) { box.style.borderColor = 'rgba(220,80,80,.4)'; span.style.color = '#b3261e'; span.textContent = 'Eligibility Revoked'; }
    else if (r.eligible) { box.style.borderColor = 'rgba(50,200,80,.4)'; span.style.color = '#1e7a38'; span.textContent = 'Eligible for Relief Distribution'; }
    else { box.style.borderColor = 'rgba(230,170,40,.4)'; span.style.color = '#9a6a00'; span.textContent = 'Not Currently Eligible'; }
    status.appendChild(span);
    reason.textContent = r.eligibilityReason || '';
  }

  function renderIdStatus(r) {
    var box = document.getElementById('idStatusBox'); if (!box) return;
    box.textContent = '';
    var title = document.createElement('div');
    title.style.cssText = 'font-size:.62rem;font-weight:800;letter-spacing:1.5px;color:var(--g5);text-transform:uppercase;margin-bottom:5px;';
    title.textContent = 'ID Verification';
    var line = document.createElement('div');
    if (r.idVerified) {
      line.style.cssText = 'font-size:.82rem;font-weight:700;color:#1e7a38;';
      line.textContent = '[✓] ID verified by barangay staff (' + (r.idType || 'Valid ID') + ')';
      box.style.borderColor = 'rgba(50,200,80,.3)';
    } else if (r.idPhotoStatus === 'pending') {
      line.style.cssText = 'font-size:.82rem;font-weight:700;color:#1a6aaa;';
      line.textContent = 'Photo Submitted: Kasalukuyang sinusuri ng Barangay Admin ang inyong ' + (r.idType || 'ID') + ' photo';
      box.style.borderColor = 'rgba(41,128,185,.4)';
    } else if (r.idPhotoStatus === 'rejected') {
      line.style.cssText = 'font-size:.82rem;font-weight:700;color:#b3261e;';
      line.textContent = 'Photo Rejected: ' + (r.idPhotoRejectReason || 'Malabo ang kuha') + '. Mag-upload muli sa ibaba.';
      box.style.borderColor = 'rgba(231,76,60,.4)';
    } else {
      line.style.cssText = 'font-size:.82rem;font-weight:700;color:#9a6a00;';
      line.textContent = 'Action Required: Dalhin ang ' + (r.idType || 'valid ID') + ' sa Barangay Hall o mag-upload sa ibaba';
      box.style.borderColor = 'rgba(240,192,64,.3)';
    }
    box.appendChild(title); box.appendChild(line);
  }

  // ── Render Mobile / Online ID Photo Upload ──
  var preparedCompressedDataUrl = null;
  function renderIdUploadSection(r) {
    var section = document.getElementById('idUploadSection');
    var feedback = document.getElementById('idUploadFeedback');
    if (!section) return;

    if (r.idVerified) {
      section.style.display = 'none';
      return;
    }
    section.style.display = 'block';

    if (r.idPhotoStatus === 'pending') {
      feedback.style.display = 'block';
      feedback.style.color = '#1a6aaa';
      feedback.textContent = '[✓] Naisumite na ang inyong ID photo. Hinihintay na lamang ang pagsusuri ng Barangay Admin.';
    } else if (r.idPhotoStatus === 'rejected') {
      feedback.style.display = 'block';
      feedback.style.color = '#b3261e';
      feedback.textContent = '[!] Hindi tinanggap ang nakaraang litrato (' + (r.idPhotoRejectReason || 'Malabo ang kuha') + '). Mag-upload muli ng mas malinaw na litrato sa ibaba:';
    } else {
      feedback.style.display = 'none';
    }
  }

  // ── Render Question 3: Claim History ──
  function renderClaimHistory(r) {
    var list = document.getElementById('claimHistoryList');
    var badge = document.getElementById('claimHistoryBadge');
    if (!list) return;

    var claimsMap = r.claims || {};
    var claims = Object.keys(claimsMap).map(function (k) { return claimsMap[k]; });

    // Fallback: If r.lastClaimAt exists but no claims map was recorded yet (legacy or initial update)
    if (!claims.length && r.lastClaimAt) {
      claims.push({
        eventTitle: r.lastClaimTitle || 'Relief Distribution',
        claimedAt: r.lastClaimAt,
        items: []
      });
    }

    if (badge) badge.textContent = claims.length + ' record' + (claims.length === 1 ? '' : 's');

    if (!claims.length) {
      list.innerHTML = '<div class="portal-empty-txt">Wala pang naitalang natanggap na ayuda para sa inyong sambahayan. Ipapakita rito ang mga relief pack kapag na-scan na ang inyong QR code sa distribution.</div>';
      return;
    }

    // Sort newest first
    claims.sort(function (a, b) {
      var tA = new Date(a.claimedAt || 0).getTime(), tB = new Date(b.claimedAt || 0).getTime();
      return tB - tA;
    });

    list.innerHTML = claims.map(function (c) {
      var its = 'Walang detalye ng aytem';
      if (c.items && c.items.length) {
        its = c.items.map(function (it) {
          return esc(it.name) + ' (' + (it.qty || 1) + ' ' + esc(it.unit || 'pack') + ')';
        }).join(', ');
      }
      return '<div class="portal-claim-card">' +
        '<div class="portal-claim-top">' +
        '<span class="portal-claim-title">' + esc(c.eventTitle || 'Relief Distribution') + '</span>' +
        '<span class="portal-section-badge" style="background:rgba(39,174,96,.2);color:#1e7a38;border:1px solid rgba(39,174,96,.4);">[✓] Natanggap</span>' +
        '</div>' +
        '<div class="portal-claim-time">Petsa at Oras: ' + fmtDate(c.claimedAt) + '</div>' +
        '<div class="portal-claim-items"><strong>Natanggap na Ayuda:</strong> ' + its + '</div>' +
        '</div>';
    }).join('');
  }

  function portalCategoryText(r) {
    var tags = typeof residentTags === 'function'
      ? residentTags(r)
      : (String((r && (r.vulnerabilityTags || r.vulnerabilityStatus)) || 'none').split(',').map(function (x) { return x.trim(); }).filter(Boolean));
    if (!tags.length) return 'None';
    return tags.map(function (t) { return VSTATUS_LABELS[t] || t; }).join(', ');
  }

  function render(r) {
    portal = r;
    var resolvedPurok = (typeof purokOf === 'function' ? purokOf(r) : '') || r.purok || '—';
    var resolvedSitio = (typeof sitioOf === 'function' ? sitioOf(r) : '') || r.sitio || '—';
    setText('qName', r.name || '—'); setText('qAddress', r.address || '—');
    setText('qPurok', resolvedPurok); setText('qSitio', resolvedSitio);
    setText('qContact', r.contact || '—'); setText('qFamily', (r.familySize || 1) + ' member(s)');
    setText('qVstatus', portalCategoryText(r));
    renderStatus(r); renderEligibility(r); renderIdStatus(r);
    renderStepper(r); renderClaimHistory(r); renderIdUploadSection(r);
    loadDistributionEvents();
  }

  // Live updates from the resident's own record (cleaned up when the page closes)
  unsub = onPortalChange(token, function (r) {
    if (!r) { sessionStorage.removeItem('portalToken'); sessionStorage.removeItem('justRegistered'); alert('This QR record no longer exists. Please register again or ask barangay staff.'); location.href = 'resident-register.html'; return; }
    if (!isPortalVerified(r)) {
      var qrcEl = document.getElementById('qrc'); if (qrcEl) qrcEl.innerHTML = '';
      qrBuilt = false;
      sessionStorage.removeItem('portalToken');
      sessionStorage.removeItem('justRegistered');
      var msg = r.revoked
        ? 'Your household eligibility has been revoked. Please contact Barangay Sta. Fe Hall.'
        : (r.idPhotoStatus === 'rejected'
          ? 'Your submitted ID was rejected (' + (r.idPhotoRejectReason || 'Unclear ID photo') + '). Please contact Barangay Sta. Fe Hall.'
          : 'Your registration is still awaiting Barangay Admin ID verification and approval before accessing the portal and QR Pass.');
      alert(msg);
      location.href = 'resident-register.html#find';
      return;
    }
    ensureQrRendered();
    render(r);
  }, function () { setText('eligibilityReason', 'Could not load your status. Check your connection.'); });
  window.addEventListener('pagehide', function () { if (unsub) unsub(); });

  // ── Render Question 2: Upcoming Distribution Events ──
  var VSTATUS_TARGET_NAMES = {
    all: 'Lahat ng Rehistradong Residente',
    none: 'Regular na Residente',
    indigent: 'Indigent / 4Ps Beneficiary',
    pwd: 'PWD (May Kapansanan)',
    senior: 'Senior Citizen',
    disaster: 'Apektado ng Kalamidad'
  };

  function loadDistributionEvents() {
    var list = document.getElementById('distEventsList');
    var badge = document.getElementById('distEventsBadge');
    if (!list) return;

    var fetcher = (typeof getPublicDistributionEvents === 'function') ? getPublicDistributionEvents : getEvents;
    fetcher().then(function (events) {
      var dist = (events || []).filter(function (e) {
        return e.category === 'distribution' && (e.status === 'ongoing' || e.status === 'upcoming');
      });

      if (badge) badge.textContent = dist.length + ' schedule' + (dist.length === 1 ? '' : 's');

      if (!dist.length) {
        list.innerHTML = '<div class="portal-empty-txt">Wala pang nakatakdang pamamahagi ng ayuda sa kasalukuyan. Regular na i-check ang portal na ito o tingnan ang mga anunsyo sa ibaba.</div>';
        return;
      }

      list.innerHTML = dist.map(function (e) {
        var isOngoing = e.status === 'ongoing';
        var tag = isOngoing
          ? '<span class="event-tag-ongoing">[Ongoing] Kasalukuyang Namimigay</span>'
          : '<span class="event-tag-upcoming">[Upcoming] Paparating</span>';

        var groups = (e.targetGroup || 'all').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        var isForAll = !groups.length || groups.indexOf('all') !== -1;
        var resTagsList = typeof residentTags === 'function'
          ? residentTags(portal)
          : [portal ? (portal.vulnerabilityStatus || 'none') : 'none'];
        var residentVstat = resTagsList[0] || 'none';
        var groupMatches = isForAll || resTagsList.some(function (t) { return groups.indexOf(t) !== -1; });

        var puroks = (e.targetPurok || 'all').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        var isPurokAll = !puroks.length || puroks.indexOf('all') !== -1;
        var residentPurok = portal ? ((typeof purokOf === 'function' ? purokOf(portal) : '') || portal.purok || '') : '';
        var purokMatches = isPurokAll || puroks.some(function (p) {
          return residentPurok && residentPurok.indexOf(p) !== -1;
        });

        var sitios = (e.targetSitio || 'all').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        var isSitioAll = !sitios.length || sitios.indexOf('all') !== -1;
        var residentSitio = portal ? ((typeof sitioOf === 'function' ? sitioOf(portal) : '') || '') : '';
        var sitioMatches = isSitioAll || sitios.some(function (st) {
          if (!residentSitio) return false;
          if (residentSitio.toLowerCase() === st.toLowerCase()) return true;
          return typeof canonicalSitio === 'function' && residentPurok && canonicalSitio(residentPurok, st) === residentSitio;
        });

        var isResidentTargeted = groupMatches && purokMatches && sitioMatches;
        var targetLabel = isForAll
          ? 'Lahat ng Rehistradong Residente'
          : groups.map(function (g) { return VSTATUS_TARGET_NAMES[g] || g; }).join(', ');
        var purokLabel = (isPurokAll ? 'Lahat ng Purok' : puroks.join(', ')) + (isSitioAll ? '' : ' (' + sitios.join(', ') + ')');

        var eligibilityTag = '';
        var targetAdvisory = '';

        if (isResidentTargeted) {
          eligibilityTag = '<span class="event-tag-eligible">[✓ Kasama ang Inyong Sambahayan]</span>';
        } else {
          eligibilityTag = '<span class="event-tag-not-targeted">[Para sa ' + esc(targetLabel) + ' Lamang]</span>';
          targetAdvisory = '<div class="portal-target-note" style="background:rgba(240,192,64,.15);border-left:3px solid #9a6a00;color:#6b4e00;">' +
            '<strong>Paalala ukol sa Schedule:</strong> Ang pamamahagi na ito ay partikular para sa mga <u>' + esc(targetLabel) + '</u> (' + esc(purokLabel) + '). ' +
            'Dahil ang inyong rehistradong kategorya ay <em>' + esc(VSTATUS_TARGET_NAMES[residentVstat] || residentVstat) + '</em>, hindi po kayo kabilang sa batch na ito upang maiwasan ang abala at siksikan sa pila.' +
            '</div>';
        }

        var mult = (typeof rationMultiplier === 'function' && portal) ? rationMultiplier(portal.familySize, e.rationingMode) : 1;
        var itemsList = '<span style="font-size:.68rem;color:var(--text-pale);font-style:italic;">Iaanunsyo ang relief pack contents</span>';
        if (e.items && Object.keys(e.items).length) {
          var pills = Object.keys(e.items).map(function (k) {
            var it = e.items[k], scaledQty = (parseInt(it.qty, 10) || 1) * mult;
            return '<span class="portal-pack-pill">' + esc(it.name) + ' (' + scaledQty + ' ' + esc(it.unit || 'pack') + (mult > 1 ? ' · ' + mult + 'x family tier' : '') + ')</span>';
          }).join('');
          itemsList = '<div class="portal-pack-tags">' + pills + '</div>';
        }

        return '<div class="portal-event-card ' + (isOngoing ? 'ev-ongoing' : 'ev-upcoming') + '">' +
          '<div class="portal-event-top">' +
          '<span class="portal-event-title">' + esc(e.title) + '</span>' +
          '<div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">' + tag + ' ' + eligibilityTag + '</div>' +
          '</div>' +
          '<div class="portal-event-meta">' +
          '<div><strong>Petsa at Oras:</strong> ' + esc(fmtEventDate(e.eventDate, e.eventTime)) + '</div>' +
          '<div><strong>Lugar:</strong> ' + esc(e.location || 'Barangay Sta. Fe') + '</div>' +
          '<div><strong>Target Beneficiaries:</strong> ' + esc(targetLabel) + ' <span style="opacity:.8;">(' + esc(purokLabel) + ')</span></div>' +
          (e.description ? '<div style="margin-top:4px;">' + esc(e.description) + '</div>' : '') +
          '</div>' +
          targetAdvisory +
          '<div class="portal-event-pack">' +
          '<div class="portal-pack-label">Mga Matatanggap Bawat Sambahayan:</div>' +
          itemsList +
          '</div>' +
          '</div>';
      }).join('');
    }).catch(function () {
      list.innerHTML = '<div class="portal-empty-txt">Hindi ma-load ang schedule sa ngayon. Pakisuri ang koneksyon.</div>';
    });
  }
  loadDistributionEvents();

  // Announcements (public)
  var allAnnouncementsList = [];
  getAnnouncements().then(function (anns) {
    if (!anns || !anns.length) return;
    allAnnouncementsList = anns;
    var panel = document.getElementById('annPanel'), list = document.getElementById('annList');
    if (!panel || !list) return;
    panel.style.display = 'block';
    var CATICONS = { general: '[Notice]', schedule: '[Schedule]', advisory: '[Advisory]', eligibility: '[Criteria]' };
    list.innerHTML = anns.map(function (a, idx) {
      var thumb = a.image ? '<img src="' + esc(a.image) + '" style="height:54px;width:70px;object-fit:cover;border-radius:6px;flex-shrink:0;border:1px solid #cfe3bd;margin-left:8px;"/>' : '';
      var photoBadge = a.image ? ' <span class="ba" style="background:rgba(110,194,71,.2);color:#2d5a1b;font-size:.56rem;padding:2px 6px;">[Photo]</span>' : '';
      var snippet = esc(a.body || '');
      if (snippet.length > 90) snippet = snippet.slice(0, 90) + '...';
      return '<div class="portal-ann-item" data-ann-idx="' + idx + '" title="Click to view full announcement">' +
        '<div style="flex:1;min-width:0;">' +
          '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:3px;">' +
            '<span class="ba" style="background:rgba(110,194,71,.16);color:var(--g6);font-size:.58rem;padding:2px 6px;">' + (CATICONS[a.category] || '[Notice]') + '</span>' +
            photoBadge +
            '<span style="font-size:.62rem;color:var(--text-pale);">' + fmtDate(a.createdAt) + '</span>' +
          '</div>' +
          '<div class="portal-ann-title" style="font-size:.82rem;font-weight:800;color:var(--white);margin-bottom:4px;line-height:1.3;">' + esc(a.title) + '</div>' +
          '<div style="font-size:.7rem;color:var(--text-pale);line-height:1.4;margin-bottom:4px;">' + snippet + '</div>' +
          '<div style="font-size:.62rem;font-weight:700;color:var(--g5);">Tingnan ang buong detalye →</div>' +
        '</div>' +
        thumb +
      '</div>';
    }).join('');

    list.querySelectorAll('.portal-ann-item').forEach(function (el) {
      el.addEventListener('click', function () {
        var idx = parseInt(this.dataset.annIdx, 10);
        var item = allAnnouncementsList[idx];
        if (item) openAnnModal(item);
      });
    });
  }).catch(function () { });

  function openAnnModal(a) {
    var modal = document.getElementById('annModal');
    if (!modal) return;
    var CATICONS = { general: '[Notice]', schedule: '[Schedule]', advisory: '[Advisory]', eligibility: '[Criteria]' };
    var catEl = document.getElementById('modalAnnCat');
    var metaEl = document.getElementById('modalAnnMeta');
    var titEl = document.getElementById('modalAnnTitle');
    var bodyEl = document.getElementById('modalAnnBody');
    var imgWrap = document.getElementById('modalAnnImgWrap');
    var imgEl = document.getElementById('modalAnnImg');
    var imgLink = document.getElementById('modalAnnImgLink');

    if (catEl) catEl.textContent = CATICONS[a.category] || '[Notice]';
    if (metaEl) metaEl.textContent = fmtDate(a.createdAt) + ' · Inilathala ni: ' + (a.postedBy || 'Barangay Sta. Fe');
    if (titEl) titEl.textContent = a.title || '';
    if (bodyEl) bodyEl.textContent = a.body || '';

    if (a.image && imgWrap && imgEl) {
      imgWrap.style.display = 'block';
      imgEl.src = a.image;
      if (imgLink) imgLink.href = a.image;
    } else if (imgWrap) {
      imgWrap.style.display = 'none';
      if (imgEl) imgEl.src = '';
    }

    modal.classList.add('open');
  }

  function closeAnnModal() {
    var modal = document.getElementById('annModal');
    if (modal) modal.classList.remove('open');
  }

  var cBtn1 = document.getElementById('annModalCloseBtn');
  var cBtn2 = document.getElementById('annModalCloseBtn2');
  var annM = document.getElementById('annModal');
  if (cBtn1) cBtn1.addEventListener('click', closeAnnModal);
  if (cBtn2) cBtn2.addEventListener('click', closeAnnModal);
  if (annM) {
    annM.addEventListener('click', function (e) {
      if (e.target === this) closeAnnModal();
    });
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeAnnModal();
  });

  // ── ID Photo Upload Wiring ──
  var idFileInput = document.getElementById('idPhotoInput');
  var idSubmitBtn = document.getElementById('idPhotoSubmitBtn');
  var idPreviewWrap = document.getElementById('idUploadPreviewWrap');
  var idPreviewImg = document.getElementById('idUploadPreview');
  var idSizeTxt = document.getElementById('idUploadSizeTxt');
  var idFeedback = document.getElementById('idUploadFeedback');

  if (idFileInput) {
    idFileInput.addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      if (!file) return;

      if (idFeedback) {
        idFeedback.style.display = 'block';
        idFeedback.style.color = '#9a6a00';
        idFeedback.textContent = 'Kasalukuyang pinaliliit at pino-proseso ang litrato...';
      }

      compressImageFile(file, 800, 0.65).then(function (res) {
        preparedCompressedDataUrl = res.dataUrl;
        if (idPreviewImg) idPreviewImg.src = res.dataUrl;
        if (idPreviewWrap) idPreviewWrap.style.display = 'block';
        if (idSizeTxt) idSizeTxt.textContent = 'Litrato na-compress: ' + res.sizeKb + ' KB (Ligtas para sa storage ng system)';
        if (idSubmitBtn) {
          idSubmitBtn.style.display = 'inline-block';
          idSubmitBtn.disabled = false;
          idSubmitBtn.textContent = 'I-send sa Admin (' + res.sizeKb + ' KB)';
        }
        if (idFeedback) {
          idFeedback.style.display = 'block';
          idFeedback.style.color = '#1e7a38';
          idFeedback.textContent = '[✓] Handa nang ipadala. I-tap ang "I-send sa Admin" sa ibaba.';
        }
      }).catch(function (err) {
        alert(err && err.message ? err.message : 'Hindi ma-proseso ang napiling litrato.');
        if (idFeedback) idFeedback.style.display = 'none';
      });
    });
  }

  if (idSubmitBtn) {
    idSubmitBtn.addEventListener('click', function () {
      if (!preparedCompressedDataUrl || !token) return;
      idSubmitBtn.disabled = true;
      idSubmitBtn.textContent = 'Isinusumite...';
      if (idFeedback) {
        idFeedback.style.display = 'block';
        idFeedback.style.color = '#9a6a00';
        idFeedback.textContent = 'Ipinapadala sa Barangay Admin...';
      }

      submitResidentIdPhoto(token, preparedCompressedDataUrl, (portal && portal.idType) || 'Valid ID').then(function () {
        if (idFeedback) {
          idFeedback.style.display = 'block';
          idFeedback.style.color = '#1e7a38';
          idFeedback.textContent = '[✓] Matagumpay na naisumite ang inyong ID photo para sa pagsusuri ng Barangay Admin!';
        }
        idSubmitBtn.style.display = 'none';
        preparedCompressedDataUrl = null;
      }).catch(function (err) {
        console.error(err);
        idSubmitBtn.disabled = false;
        idSubmitBtn.textContent = 'Subukan Muli';
        if (idFeedback) {
          idFeedback.style.display = 'block';
          idFeedback.style.color = '#b3261e';
          idFeedback.textContent = 'Hindi naisumite ang litrato. Pakisuri ang koneksyon at subukan muli.';
        }
      });
    });
  }

  // Helper: Generate complete Official QR Pass card image (PNG)
  function generatePassImage(callback) {
    var canvas = document.createElement('canvas');
    var w = 1000, h = 760;
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d');
    if (!ctx) return callback(null);

    function roundRect(x, y, width, height, radius, fill, stroke) {
      ctx.beginPath();
      ctx.moveTo(x + radius, y);
      ctx.lineTo(x + width - radius, y);
      ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
      ctx.lineTo(x + width, y + height - radius);
      ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
      ctx.lineTo(x + radius, y + height);
      ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
      ctx.lineTo(x, y + radius);
      ctx.quadraticCurveTo(x, y, x + radius, y);
      ctx.closePath();
      if (fill) ctx.fill();
      if (stroke) ctx.stroke();
    }

    function getLines(text, maxWidth, font) {
      ctx.font = font;
      var words = String(text || '').split(' ');
      var lines = [];
      var currentLine = words[0] || '';
      for (var i = 1; i < words.length; i++) {
        var word = words[i];
        var width = ctx.measureText(currentLine + ' ' + word).width;
        if (width < maxWidth) {
          currentLine += ' ' + word;
        } else {
          lines.push(currentLine);
          currentLine = word;
        }
      }
      lines.push(currentLine);
      return lines;
    }

    var resName = (document.getElementById('qName') && document.getElementById('qName').textContent) || (portal && portal.name) || '—';
    var resAddress = (document.getElementById('qAddress') && document.getElementById('qAddress').textContent) || (portal && portal.address) || '—';
    var resPurok = (document.getElementById('qPurok') && document.getElementById('qPurok').textContent) || (portal && portal.purok) || '—';
    var resSitio = (document.getElementById('qSitio') && document.getElementById('qSitio').textContent) || (portal && portal.sitio) || '—';
    var resContact = (document.getElementById('qContact') && document.getElementById('qContact').textContent) || (portal && portal.contact) || '—';
    var resFamily = (document.getElementById('qFamily') && document.getElementById('qFamily').textContent) || (portal && ((portal.familySize || 1) + ' member(s)')) || '—';
    var resCategory = (document.getElementById('qVstatus') && document.getElementById('qVstatus').textContent) || portalCategoryText(portal) || '—';
    var passId = 'RT1-' + String(token || '').slice(0, 8).toUpperCase();

    var qrCanvas = document.querySelector('#qrc canvas'), qrImgEl = document.querySelector('#qrc img');
    var qrSrc = qrCanvas ? qrCanvas.toDataURL('image/png') : (qrImgEl ? qrImgEl.src : null);

    var logo = new Image();
    var qrImg = new Image();
    var loaded = 0;
    var done = false;

    function renderAll() {
      if (done) return;
      done = true;

      // 1. Background & Outer Card
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = '#275924';
      ctx.lineWidth = 2.5;
      roundRect(14, 14, w - 28, h - 28, 16, false, true);

      // 2. Header
      var logoX = 42, logoY = 32, logoSize = 88;
      ctx.save();
      ctx.beginPath();
      ctx.arc(logoX + logoSize / 2, logoY + logoSize / 2, logoSize / 2, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      if (logo.complete && logo.naturalWidth) {
        ctx.drawImage(logo, logoX, logoY, logoSize, logoSize);
      }
      ctx.restore();

      var centerHeaderX = 540;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      ctx.font = 'bold 12px "Segoe UI", Roboto, sans-serif';
      ctx.fillStyle = '#555555';
      ctx.fillText('REPUBLIKA NG PILIPINAS · LALAWIGAN NG ZAMBALES', centerHeaderX, 48);

      ctx.font = '900 25px "Segoe UI", Roboto, sans-serif';
      ctx.fillStyle = '#1e4a17';
      ctx.fillText('BARANGAY STA. FE', centerHeaderX, 78);

      ctx.font = '600 13px "Segoe UI", Roboto, sans-serif';
      ctx.fillStyle = '#444444';
      ctx.fillText('Bayan ng San Marcelino', centerHeaderX, 102);

      var pillW = 340, pillH = 28, pillX = centerHeaderX - pillW / 2, pillY = 120;
      ctx.fillStyle = '#265c24';
      roundRect(pillX, pillY, pillW, pillH, 14, true, false);

      ctx.font = '800 12px "Segoe UI", Roboto, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText('OPISYAL NA QR PASS NG SAMBAHAYAN', centerHeaderX, pillY + pillH / 2);

      ctx.strokeStyle = '#275924';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(32, 164);
      ctx.lineTo(w - 32, 164);
      ctx.stroke();

      // 3. Body Section
      var bodyTop = 180;
      var cardHeight = 445;

      // Left: QR Card
      var qrBoxX = 32, qrBoxY = bodyTop, qrBoxW = 280, qrBoxH = cardHeight;
      ctx.fillStyle = '#f9fbf8';
      ctx.strokeStyle = '#cde0c9';
      ctx.lineWidth = 1;
      roundRect(qrBoxX, qrBoxY, qrBoxW, qrBoxH, 12, true, true);

      var qrSize = 220;
      var qrX = qrBoxX + (qrBoxW - qrSize) / 2;
      var qrY = qrBoxY + 16;
      if (qrImg.complete && qrImg.naturalWidth) {
        ctx.drawImage(qrImg, qrX, qrY, qrSize, qrSize);
      }

      ctx.textAlign = 'center';
      ctx.font = 'bold 14px monospace, "Courier New", sans-serif';
      ctx.fillStyle = '#265c24';
      ctx.fillText('PASS ID: ' + passId, qrBoxX + qrBoxW / 2, qrBoxY + 265);

      ctx.font = '600 11.5px "Segoe UI", Roboto, sans-serif';
      ctx.fillStyle = '#666666';
      ctx.fillText('I-scan sa bawat pamamahagi ng ayuda', qrBoxX + qrBoxW / 2, qrBoxY + 290);

      // Right: Profile Information Card
      var infoX = 330, infoY = bodyTop, infoW = w - 32 - infoX, infoH = cardHeight;
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#cde0c9';
      ctx.lineWidth = 1;
      roundRect(infoX, infoY, infoW, infoH, 12, true, true);

      var infoHeadH = 38;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(infoX + 12, infoY);
      ctx.lineTo(infoX + infoW - 12, infoY);
      ctx.quadraticCurveTo(infoX + infoW, infoY, infoX + infoW, infoY + 12);
      ctx.lineTo(infoX + infoW, infoY + infoHeadH);
      ctx.lineTo(infoX, infoY + infoHeadH);
      ctx.lineTo(infoX, infoY + 12);
      ctx.quadraticCurveTo(infoX, infoY, infoX + 12, infoY);
      ctx.closePath();
      ctx.fillStyle = '#eef6ec';
      ctx.fill();
      ctx.strokeStyle = '#cde0c9';
      ctx.stroke();
      ctx.restore();

      ctx.textAlign = 'left';
      ctx.font = '800 12px "Segoe UI", Roboto, sans-serif';
      ctx.fillStyle = '#1e4a17';
      ctx.fillText('IMPORMASYON NG SAMBAHAYAN / PROFILE', infoX + 14, infoY + infoHeadH / 2);

      var bRecW = 120, bRecH = 22, bRecX = infoX + infoW - bRecW - 12, bRecY = infoY + (infoHeadH - bRecH) / 2;
      ctx.fillStyle = '#265c24';
      roundRect(bRecX, bRecY, bRecW, bRecH, 4, true, false);
      ctx.textAlign = 'center';
      ctx.font = '800 10px "Segoe UI", Roboto, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText('BARANGAY RECORD', bRecX + bRecW / 2, bRecY + bRecH / 2);

      var sitioCardVal = (resSitio && resSitio !== '—') ? ((/^sitio\s+/i.test(resSitio) ? resSitio : ('Sitio ' + resSitio))) : '';
      var fields = [
        { label: 'NAME', value: resName },
        { label: 'ADDRESS', value: resAddress, isAddress: true },
        { label: 'PUROK / SITIO', value: sitioCardVal ? (resPurok + ' - ' + sitioCardVal) : resPurok },
        { label: 'CONTACT', value: resContact },
        { label: 'FAMILY', value: resFamily },
        { label: 'CATEGORY', value: resCategory }
      ];

      var rowY = infoY + infoHeadH + 8;
      var lblX = infoX + 14;
      var valX = infoX + 125;
      var maxValW = infoW - 140;

      for (var f = 0; f < fields.length; f++) {
        var item = fields[f];
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';

        ctx.font = '800 12px "Segoe UI", Roboto, sans-serif';
        ctx.fillStyle = '#555555';
        ctx.fillText(item.label, lblX, rowY + 6);

        ctx.font = '700 13px "Segoe UI", Roboto, sans-serif';
        ctx.fillStyle = '#111111';

        var rowH = 36;
        if (item.isAddress) {
          var addrLines = getLines(item.value, maxValW, '700 13px "Segoe UI", Roboto, sans-serif');
          for (var l = 0; l < addrLines.length; l++) {
            ctx.fillText(addrLines[l], valX, rowY + 6 + (l * 18));
          }
          rowH = Math.max(36, 12 + (addrLines.length * 18));
        } else {
          ctx.fillText(item.value, valX, rowY + 6);
        }

        if (f < fields.length - 1) {
          ctx.strokeStyle = '#edf3eb';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(infoX, rowY + rowH);
          ctx.lineTo(infoX + infoW, rowY + rowH);
          ctx.stroke();
        }

        rowY += rowH;
      }

      // 4. Footer Section
      ctx.strokeStyle = '#d8e6d5';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(32, 646);
      ctx.lineTo(w - 32, 646);
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = 'italic 11px "Segoe UI", Roboto, sans-serif';
      ctx.fillStyle = '#555555';
      ctx.fillText('Paalala: Ang opisyal na QR pass na ito ay para lamang sa rehistradong sambahayan. Bawal ipahiram o kopyahin nang walang pahintulot ng Barangay Sta. Fe.', w / 2, 672);

      ctx.font = 'italic 10px "Segoe UI", Roboto, sans-serif';
      ctx.fillStyle = '#888888';
      ctx.fillText('ReliefTrack Digital System · Barangay Sta. Fe, San Marcelino, Zambales', w / 2, 694);

      try {
        var pngDataUrl = canvas.toDataURL('image/png');
        callback(pngDataUrl, canvas);
      } catch (err) {
        console.error('Canvas export error:', err);
        callback(null, null);
      }
    }

    function checkReady() {
      loaded++;
      if (loaded >= 2) {
        renderAll();
      }
    }

    logo.onload = checkReady;
    logo.onerror = checkReady;
    logo.src = (typeof BARANGAY_LOGO_DATA_URI !== 'undefined' && BARANGAY_LOGO_DATA_URI) ? BARANGAY_LOGO_DATA_URI : 'barangay-logo.jpeg';

    qrImg.onload = checkReady;
    qrImg.onerror = checkReady;
    qrImg.src = qrSrc;

    // Safety timeout in case images are already loaded or slow
    setTimeout(function () {
      renderAll();
    }, 400);
  }

  // Pure JavaScript PDF-1.4 builder for the Official Printable QR Pass
  function buildPassPdf(jpegBytes, widthPx, heightPx, resName) {
    var PW = 595.28, PH = 841.89; // Standard A4 portrait in points (1/72 inch)
    var cardW = 535.0;
    var cardH = Number((cardW * (heightPx / widthPx)).toFixed(2));
    var cardX = Number(((PW - cardW) / 2).toFixed(2));
    var cardY = Number(((PH - cardH) / 2).toFixed(2));

    var contentStream = 'q\n' +
      cardW + ' 0 0 ' + cardH + ' ' + cardX + ' ' + cardY + ' cm\n' +
      '/PassImg Do\n' +
      'Q\n';

    var objs = [];
    function add(o) { objs.push(o); return objs.length; }

    var catObj = add(null);
    var pagesObj = add(null);
    var imgObj = add(null);
    var contentObj = add(null);
    var pageObj = add(null);
    var infoObj = add(null);

    objs[catObj - 1] = '<< /Type /Catalog /Pages ' + pagesObj + ' 0 R >>';
    objs[pagesObj - 1] = '<< /Type /Pages /Count 1 /Kids [' + pageObj + ' 0 R] >>';
    objs[pageObj - 1] = '<< /Type /Page /Parent ' + pagesObj + ' 0 R /MediaBox [0 0 ' + PW + ' ' + PH + '] /Resources << /XObject << /PassImg ' + imgObj + ' 0 R >> >> /Contents ' + contentObj + ' 0 R >>';
    objs[contentObj - 1] = {
      stream: contentStream,
      dict: '<< /Length ' + contentStream.length + ' >>'
    };
    objs[imgObj - 1] = {
      stream: jpegBytes,
      dict: '<< /Type /XObject /Subtype /Image /Width ' + widthPx + ' /Height ' + heightPx + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpegBytes.length + ' >>'
    };
    var cleanTitle = String(resName || 'Resident').replace(/[^\x20-\x7E]/g, '');
    objs[infoObj - 1] = '<< /Title (ReliefTrack QR Pass - ' + cleanTitle + ') /Producer (ReliefTrack) /Creator (ReliefTrack) >>';

    var chunks = [], offsets = [], pos = 0;
    function toBytes(s) {
      var u = new Uint8Array(s.length);
      for (var i = 0; i < s.length; i++) {
        u[i] = s.charCodeAt(i) & 255;
      }
      return u;
    }
    function push(b) {
      var u = (typeof b === 'string') ? toBytes(b) : b;
      chunks.push(u);
      pos += u.length;
    }

    push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    objs.forEach(function (o, i) {
      offsets.push(pos);
      push((i + 1) + ' 0 obj\n');
      if (typeof o === 'string') {
        push(o + '\n');
      } else {
        push(o.dict + '\nstream\n');
        push(o.stream);
        push('\nendstream\n');
      }
      push('endobj\n');
    });

    var xref = pos;
    push('xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n');
    offsets.forEach(function (off) {
      push(('0000000000' + off).slice(-10) + ' 00000 n \n');
    });
    push('trailer\n<< /Size ' + (objs.length + 1) + ' /Root ' + catObj + ' 0 R /Info ' + infoObj + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');

    var out = new Uint8Array(pos), p0 = 0;
    chunks.forEach(function (c) {
      out.set(c, p0);
      p0 += c.length;
    });
    return out;
  }
  window.buildPassPdf = buildPassPdf;

  // Download Official QR Pass Card as PDF (matching the official Print QR Pass)
  document.getElementById('dlBtn').addEventListener('click', function () {
    var btn = document.getElementById('dlBtn');
    var origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Generating PDF...';

    generatePassImage(function (pngDataUrl, passCanvas) {
      btn.disabled = false;
      btn.textContent = origText;

      var resName = (document.getElementById('qName') && document.getElementById('qName').textContent) || (portal && portal.name) || 'resident';
      var safeName = String(resName).replace(/[^A-Za-z0-9]+/g, '_').slice(0, 40);

      if (passCanvas && typeof passCanvas.toDataURL === 'function') {
        try {
          var jpegUri = passCanvas.toDataURL('image/jpeg', 0.95);
          var b64 = jpegUri.split(',')[1];
          var bin = atob(b64);
          var jpegBytes = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) {
            jpegBytes[i] = bin.charCodeAt(i);
          }
          var pdfBytes = buildPassPdf(jpegBytes, passCanvas.width, passCanvas.height, resName);
          var blob = new Blob([pdfBytes], { type: 'application/pdf' });
          var blobUrl = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = blobUrl;
          a.download = 'ReliefTrack-QR-Pass-' + safeName + '.pdf';
          document.body.appendChild(a);
          a.click();
          setTimeout(function () {
            document.body.removeChild(a);
            URL.revokeObjectURL(blobUrl);
          }, 2000);
          return;
        } catch (e) {
          console.error('PDF generation from pass canvas failed:', e);
        }
      }

      // Fallback if canvas is not exportable or in testing environment
      var fallbackUrl = pngDataUrl;
      if (!fallbackUrl) {
        var qrcCanvas = document.querySelector('#qrc canvas'), qrcImg = document.querySelector('#qrc img');
        fallbackUrl = qrcCanvas ? qrcCanvas.toDataURL('image/png') : (qrcImg ? qrcImg.src : null);
      }
      if (!fallbackUrl) {
        alert('QR pass is not ready yet. Please wait a moment.');
        return;
      }

      var fa = document.createElement('a');
      fa.href = fallbackUrl;
      fa.download = 'ReliefTrack-QR-Pass-' + safeName + '.png';
      document.body.appendChild(fa);
      fa.click();
      document.body.removeChild(fa);
    });
  });

  // Print QR Pass with Resident Profile Information
  var printBtn = document.getElementById('printBtn');
  if (printBtn) {
    printBtn.addEventListener('click', function () {
      var canvas = document.querySelector('#qrc canvas'), img = document.querySelector('#qrc img');
      var qrSrc = canvas ? canvas.toDataURL('image/png') : (img ? img.src : null);

      var wrap = document.getElementById('printQrImgWrap');
      if (wrap) {
        wrap.innerHTML = qrSrc ? '<img src="' + qrSrc + '" alt="QR Code" style="width:170px;height:170px;display:block;margin:0 auto;" />' : '';
      }

      // Populate profile info into print table
      setText('printName', (document.getElementById('qName') && document.getElementById('qName').textContent) || (portal && portal.name) || '—');
      setText('printAddress', (document.getElementById('qAddress') && document.getElementById('qAddress').textContent) || (portal && portal.address) || '—');
      setText('printPurok', (document.getElementById('qPurok') && document.getElementById('qPurok').textContent) || (portal && portal.purok) || '—');
      setText('printSitio', (document.getElementById('qSitio') && document.getElementById('qSitio').textContent) || (portal && portal.sitio) || '—');
      setText('printContact', (document.getElementById('qContact') && document.getElementById('qContact').textContent) || (portal && portal.contact) || '—');
      setText('printFamily', (document.getElementById('qFamily') && document.getElementById('qFamily').textContent) || (portal && ((portal.familySize || 1) + ' member(s)')) || '—');
      setText('printCategory', (document.getElementById('qVstatus') && document.getElementById('qVstatus').textContent) || portalCategoryText(portal) || '—');
      setText('printQrToken', 'PASS ID: RT1-' + String(token || '').slice(0, 8).toUpperCase());

      window.print();
    });
  }

  var backBtn = document.getElementById('backBtn');
  if (backBtn) backBtn.addEventListener('click', function () { location.href = 'resident-register.html'; });

  var homeBtn = document.getElementById('homeBtn');
  if (homeBtn) homeBtn.addEventListener('click', function () { location.href = 'index.html'; });
})();
