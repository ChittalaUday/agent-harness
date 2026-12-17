// ═══ Tab Navigation ═══
document.querySelectorAll('.tab-btn').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(t => t.setAttribute('aria-selected', 'false'));
    document.querySelectorAll('.tab-panel').forEach(p => p.setAttribute('aria-hidden', 'true'));
    tab.setAttribute('aria-selected', 'true');
    document.getElementById(tab.getAttribute('aria-controls')).setAttribute('aria-hidden', 'false');
  });
  tab.addEventListener('keydown', (e) => {
    const tabs = [...document.querySelectorAll('.tab-btn')];
    const idx = tabs.indexOf(tab);
    let nextIdx;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = tabs.length - 1;
    else return;
    e.preventDefault();
    tabs[nextIdx].focus();
    tabs[nextIdx].click();
  });
});

// ═══ Module Card Expand/Collapse ═══
document.querySelectorAll('.module-header').forEach(header => {
  const toggle = () => {
    const card = header.closest('.module-card');
    const expanded = card.classList.toggle('expanded');
    header.setAttribute('aria-expanded', expanded);
  };
  header.addEventListener('click', toggle);
  header.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
});

// ═══ Guard Card Expand/Collapse ═══
document.querySelectorAll('.guard-card').forEach(card => {
  const toggle = () => {
    const expanded = card.classList.toggle('expanded');
    card.setAttribute('aria-expanded', expanded);
  };
  card.addEventListener('click', toggle);
  card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
});

// ═══ Architecture Node Detail Panels ═══
document.querySelectorAll('.arch-node').forEach(node => {
  node.addEventListener('click', () => {
    const layer = node.closest('.arch-layer');
    const panel = layer?.querySelector('.arch-detail-panel');
    if (!panel) return;
    node.classList.toggle('active');
    const isVisible = panel.getAttribute('aria-hidden') === 'false';
    panel.setAttribute('aria-hidden', isVisible ? 'true' : 'false');
  });
  node.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); node.click(); } });
});

// ═══ Search Functionality ═══
const searchInput = document.getElementById('searchInput');
const searchClear = document.getElementById('searchClear');

searchInput?.addEventListener('input', () => {
  const query = searchInput.value.toLowerCase().trim();
  searchClear?.classList.toggle('visible', query.length > 0);

  document.querySelectorAll('.module-card').forEach(card => {
    card.style.display = card.textContent.toLowerCase().includes(query) || !query ? '' : 'none';
  });
  document.querySelectorAll('.skill-tag').forEach(tag => {
    tag.style.display = tag.textContent.toLowerCase().includes(query) || !query ? '' : 'none';
  });
  document.querySelectorAll('.config-item').forEach(item => {
    item.style.display = item.textContent.toLowerCase().includes(query) || !query ? '' : 'none';
  });
  document.querySelectorAll('.guard-card').forEach(card => {
    card.style.display = card.textContent.toLowerCase().includes(query) || !query ? '' : 'none';
  });
});

searchClear?.addEventListener('click', () => {
  searchInput.value = '';
  searchClear.classList.remove('visible');
  document.querySelectorAll('.module-card, .skill-tag, .config-item, .guard-card').forEach(el => { el.style.display = ''; });
  searchInput.focus();
});

// ═══ Filter Buttons (Modules) ═══
document.querySelectorAll('.filter-btn[data-filter]').forEach(btn => {
  btn.addEventListener('click', () => {
    const filter = btn.dataset.filter;
    btn.parentElement.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.module-card').forEach(card => {
      card.style.display = (filter === 'all' || card.dataset.category === filter) ? '' : 'none';
    });
  });
});

// ═══ Filter Buttons (Skills) ═══
document.querySelectorAll('.filter-btn[data-skill-filter]').forEach(btn => {
  btn.addEventListener('click', () => {
    const filter = btn.dataset.skillFilter;
    btn.parentElement.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.skill-tag').forEach(tag => {
      tag.style.display = (filter === 'all' || tag.dataset.skillCategory === filter) ? '' : 'none';
    });
  });
});

// ═══ Skill Tag Toggle ═══
document.querySelectorAll('.skill-tag').forEach(tag => {
  tag.addEventListener('click', () => { tag.classList.toggle('active'); });
});

// ═══ Toggle Switch ═══
const toggleAll = document.getElementById('toggleAll');
toggleAll?.addEventListener('click', () => {
  const checked = toggleAll.getAttribute('aria-checked') === 'true';
  toggleAll.setAttribute('aria-checked', !checked);
  document.querySelectorAll('.config-item .val').forEach(val => {
    val.style.opacity = !checked ? '0.3' : '1';
  });
});
toggleAll?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleAll.click(); } });

// ═══ Modal ═══
const modalOverlay = document.getElementById('modalOverlay');
const modalClose = document.getElementById('modalClose');
const modalDismiss = document.getElementById('modalDismiss');

function openModal(title, bodyHTML) {
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = bodyHTML;
  modalOverlay.setAttribute('aria-hidden', 'false');
}

function closeModal() {
  modalOverlay.setAttribute('aria-hidden', 'true');
}

modalClose?.addEventListener('click', closeModal);
modalDismiss?.addEventListener('click', closeModal);
modalOverlay?.addEventListener('click', (e) => { if (e.target === modalOverlay) closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && modalOverlay?.getAttribute('aria-hidden') === 'false') closeModal(); });

// ═══ Single authored motion: reveal on scroll (F-13: inlined observer) ═══
const revealObserver = new IntersectionObserver(
  entries => entries.forEach(e => { if (e.isIntersecting) { e.target.style.animationPlayState = 'running'; revealObserver.unobserve(e.target); } }),
  { threshold: 0.05, rootMargin: '0px 0px -40px 0px' }
);
document.querySelectorAll('[data-animate]').forEach(el => {
  el.style.animationPlayState = 'paused';
  revealObserver.observe(el);
});
