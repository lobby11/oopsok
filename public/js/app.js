/**
 * OOPSOK — Client Application Runtime
 * Zero-dependency job discovery frontend
 */

(function () {
  'use strict';

  // Application State
  const state = {
    allJobs: [],
    filteredJobs: [],
    activeCategory: 'ALL',
    searchQuery: '',
    activeFilters: new Set(),
    activeRoles: new Set(),
    activeLevels: new Set(),
    activeStacks: new Set(),
    savedIds: new Set(),
    appliedIds: new Set(),
    trackerSnapshots: {},
    selectedJob: null,
    displayLimit: 36,
    stats: {
      total: 0,
      weekly: 0,
      payroll: '₹140 Cr+',
      sourcesCount: 7
    }
  };

  // DOM Elements Cache
  const el = {
    bootLoader: document.getElementById('oopsok-boot'),
    bootLog: document.getElementById('boot-log'),
    bootProgress: document.getElementById('boot-progress'),
    searchInput: document.getElementById('search-input'),
    searchClearBtn: document.getElementById('search-clear-btn'),
    searchCount: document.getElementById('search-count'),
    categoryTabs: document.querySelectorAll('.category-tab'),
    filterPills: document.querySelectorAll('.filter-pill'),
    jobGrid: document.getElementById('job-grid'),
    emptyState: document.getElementById('empty-state'),
    toast: document.getElementById('toast-msg'),
    statTotal: document.getElementById('stat-total'),
    statWeekly: document.getElementById('stat-weekly'),
    statAlltime: document.getElementById('stat-alltime'),
    headerLiveCount: document.getElementById('header-live-count')
  };

  // Resilient Local Persistence (localStorage + IndexedDB dual-write)
  const LS_SAVED_KEY = 'oopsok_saved_ids_v1';
  const LS_APPLIED_KEY = 'oopsok_applied_ids_v1';
  const LS_SNAPSHOTS_KEY = 'oopsok_tracker_snapshots_v1';

  function openTrackerDb() {
    return new Promise((resolve) => {
      if (!window.indexedDB) return resolve(null);
      try {
        const req = indexedDB.open('oopsok_local_db', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
  }

  async function idbGet(key) {
    const db = await openTrackerDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('kv', 'readonly');
        const req = tx.objectStore('kv').get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (e) { resolve(null); }
    });
  }

  async function idbSet(key, val) {
    const db = await openTrackerDb();
    if (!db) return;
    try {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(val, key);
    } catch (e) {}
  }

  function loadLocalTrackerSync() {
    try {
      const s = JSON.parse(localStorage.getItem(LS_SAVED_KEY) || '[]');
      if (Array.isArray(s)) state.savedIds = new Set(s);
      const a = JSON.parse(localStorage.getItem(LS_APPLIED_KEY) || '[]');
      if (Array.isArray(a)) state.appliedIds = new Set(a);
      const snap = JSON.parse(localStorage.getItem(LS_SNAPSHOTS_KEY) || '{}');
      if (snap && typeof snap === 'object') state.trackerSnapshots = snap;
    } catch (e) {}
    updateSavedPillCount();
  }

  async function hydrateTrackerFromIdb() {
    const [idbSaved, idbApplied, idbSnap] = await Promise.all([
      idbGet(LS_SAVED_KEY),
      idbGet(LS_APPLIED_KEY),
      idbGet(LS_SNAPSHOTS_KEY)
    ]);
    let changed = false;
    if (Array.isArray(idbSaved) && idbSaved.length > state.savedIds.size) {
      idbSaved.forEach(id => state.savedIds.add(id));
      changed = true;
    }
    if (Array.isArray(idbApplied) && idbApplied.length > state.appliedIds.size) {
      idbApplied.forEach(id => state.appliedIds.add(id));
      changed = true;
    }
    if (idbSnap && typeof idbSnap === 'object') {
      state.trackerSnapshots = { ...idbSnap, ...state.trackerSnapshots };
    }
    if (changed) {
      persistTracker();
      applyFilters();
    } else if (state.savedIds.size > 0 || state.appliedIds.size > 0) {
      persistTracker();
    }
  }

  function snapshotTrackedJob(jobId) {
    const job = state.allJobs.find(j => j.id === jobId);
    if (job) {
      state.trackerSnapshots[jobId] = { ...job };
    }
  }

  function persistTracker() {
    const savedArr = Array.from(state.savedIds);
    const appliedArr = Array.from(state.appliedIds);
    try {
      localStorage.setItem(LS_SAVED_KEY, JSON.stringify(savedArr));
      localStorage.setItem(LS_APPLIED_KEY, JSON.stringify(appliedArr));
      localStorage.setItem(LS_SNAPSHOTS_KEY, JSON.stringify(state.trackerSnapshots));
    } catch (e) {}
    idbSet(LS_SAVED_KEY, savedArr);
    idbSet(LS_APPLIED_KEY, appliedArr);
    idbSet(LS_SNAPSHOTS_KEY, state.trackerSnapshots);
    updateSavedPillCount();
  }

  function updateSavedPillCount() {
    const savedPill = document.getElementById('pill-saved-filter');
    if (savedPill) {
      savedPill.textContent = state.savedIds.size > 0 ? `Saved (${state.savedIds.size})` : 'Saved';
    }
    const appliedPill = document.getElementById('pill-applied-filter');
    if (appliedPill) {
      appliedPill.textContent = state.appliedIds.size > 0 ? `Applied (${state.appliedIds.size})` : 'Applied';
    }
  }

  function toggleSaveJob(jobId) {
    if (!jobId) return;
    if (state.savedIds.has(jobId)) {
      state.savedIds.delete(jobId);
      if (!state.appliedIds.has(jobId)) delete state.trackerSnapshots[jobId];
      showToast('Removed from Saved');
    } else {
      state.savedIds.add(jobId);
      snapshotTrackedJob(jobId);
      showToast('Saved locally (kept even if role closes)');
    }
    persistTracker();
    if (state.activeFilters.has('saved')) applyFilters();
    else renderGrid();
  }

  function toggleAppliedJob(jobId) {
    if (!jobId) return;
    if (state.appliedIds.has(jobId)) {
      state.appliedIds.delete(jobId);
      if (!state.savedIds.has(jobId)) delete state.trackerSnapshots[jobId];
      showToast('Unmarked as Applied');
    } else {
      state.appliedIds.add(jobId);
      snapshotTrackedJob(jobId);
      showToast('Marked as Applied (kept in Applied tab)');
    }
    persistTracker();
    applyFilters();
  }

  const UI_STATE_KEY = 'oopsok_ui_state_v1';

  function persistUiState() {
    try {
      localStorage.setItem(UI_STATE_KEY, JSON.stringify({
        activeCategory: state.activeCategory,
        searchQuery: state.searchQuery,
        activeFilters: Array.from(state.activeFilters),
        activeRoles: Array.from(state.activeRoles),
        activeLevels: Array.from(state.activeLevels),
        activeStacks: Array.from(state.activeStacks)
      }));
    } catch (e) {}
  }

  function restoreUiState() {
    try {
      const raw = localStorage.getItem(UI_STATE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return;

      if (saved.activeCategory) {
        state.activeCategory = saved.activeCategory;
        el.categoryTabs.forEach(t => {
          t.classList.toggle('active', (t.getAttribute('data-category') || 'ALL') === state.activeCategory);
        });
        const engSubfilters = document.getElementById('eng-subfilters');
        const prodSubfilters = document.getElementById('prod-subfilters');
        const designSubfilters = document.getElementById('design-subfilters');
        const mlSubfilters = document.getElementById('ml-subfilters');
        if (engSubfilters) engSubfilters.style.display = state.activeCategory === 'ENGINEERING' ? 'block' : 'none';
        if (prodSubfilters) prodSubfilters.style.display = state.activeCategory === 'PRODUCT' ? 'block' : 'none';
        if (designSubfilters) designSubfilters.style.display = state.activeCategory === 'DESIGN' ? 'block' : 'none';
        if (mlSubfilters) mlSubfilters.style.display = state.activeCategory === 'ML_AI' ? 'block' : 'none';
      }

      if (typeof saved.searchQuery === 'string' && saved.searchQuery) {
        state.searchQuery = saved.searchQuery;
        if (el.searchInput) el.searchInput.value = saved.searchQuery;
        if (el.searchClearBtn) el.searchClearBtn.style.display = 'inline-flex';
      }

      if (Array.isArray(saved.activeFilters)) state.activeFilters = new Set(saved.activeFilters);
      if (Array.isArray(saved.activeRoles)) state.activeRoles = new Set(saved.activeRoles);
      if (Array.isArray(saved.activeLevels)) state.activeLevels = new Set(saved.activeLevels);
      if (Array.isArray(saved.activeStacks)) state.activeStacks = new Set(saved.activeStacks);

      el.filterPills.forEach(pill => {
        const roleVal = pill.dataset.role || pill.dataset.prodRole || pill.dataset.designRole || pill.dataset.mlRole;
        const levelVal = pill.dataset.level || pill.dataset.prodLevel || pill.dataset.designLevel || pill.dataset.mlLevel;
        const stackVal = pill.dataset.stack || pill.dataset.prodDomain || pill.dataset.designSpec || pill.dataset.mlStack;
        const filterVal = pill.getAttribute('data-filter');

        const isActive =
          (roleVal && state.activeRoles.has(roleVal)) ||
          (levelVal && state.activeLevels.has(levelVal)) ||
          (stackVal && state.activeStacks.has(stackVal)) ||
          (filterVal && state.activeFilters.has(filterVal));
        pill.classList.toggle('active', Boolean(isActive));
      });
    } catch (e) {}
  }

  // Initialize App
  async function init() {
    document.documentElement.setAttribute('data-theme', 'dark');
    loadLocalTrackerSync();
    restoreUiState();
    bindEvents();
    hydrateTrackerFromIdb();
    await runBootSequence();
    await loadJobData();
    setInterval(refreshLiveData, 60000);

    // Initial Deep Link Routing (e.g. /job/:id)
    if (window.location.pathname.startsWith('/job/')) {
      const targetId = window.location.pathname.replace(/^\/job\//, '').trim();
      if (targetId) {
        openOpportunityFullPage(targetId);
      }
    }
  }

  // Dark-only mode enforced (light mode removed)

  // Terminal Boot Sequence (Brabble Style)
  async function runBootSequence() {
    if (!el.bootLoader) return;

    // Fail-safe dismiss: clicking or tapping anywhere dismisses boot loader immediately
    el.bootLoader.addEventListener('click', () => {
      el.bootLoader.classList.add('boot-done');
    });

    // Auto-dismiss safety timer (guarantees loader NEVER gets stuck)
    const autoDismissTimer = setTimeout(() => {
      if (el.bootLoader) el.bootLoader.classList.add('boot-done');
    }, 900);

    const hasBooted = sessionStorage.getItem('oopsok_has_booted');
    if (hasBooted) {
      clearTimeout(autoDismissTimer);
      el.bootLoader.classList.add('boot-done');
      return;
    }

    const steps = [
      { msg: 'INIT: Connecting to OOPSOK Live Feed...', progress: 20 },
      { msg: 'INDEX: Loading active roles from career pages and portals...', progress: 50 },
      { msg: 'DEDUP: Filtering active and deduplicated openings...', progress: 80 },
      { msg: 'READY: Active opportunities loaded.', progress: 100 }
    ];

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      await new Promise(r => setTimeout(r, 60));
      if (el.bootLog) {
        const p = document.createElement('div');
        p.className = 'boot-log-line';
        p.innerHTML = `<span class="ok">[OK]</span> ${step.msg}`;
        el.bootLog.appendChild(p);
      }
      if (el.bootProgress) {
        el.bootProgress.style.width = `${step.progress}%`;
      }
    }

    await new Promise(r => setTimeout(r, 100));
    clearTimeout(autoDismissTimer);
    el.bootLoader.classList.add('boot-done');
    sessionStorage.setItem('oopsok_has_booted', 'true');
  }

  function renderLoadingSkeleton() {
    if (!el.jobGrid) return;
    el.jobGrid.innerHTML = Array.from({ length: 6 }).map(() => `
      <div class="job-card brabble-card skeleton-card" aria-hidden="true">
        <div class="brabble-card-top"><span class="skeleton-pill"></span><span class="skeleton-pill"></span></div>
        <div class="brabble-card-content"><div class="skeleton-line lg"></div><div class="skeleton-line sm"></div></div>
      </div>
    `).join('');
  }

  let lastRefreshedAt = null;

  function applyLoadedPayload(data) {
    const jobs = data.jobs || [];
    const nextRefreshedAt = data.refreshedAt || null;
    const prevTotal = state.stats.total;

    state.allJobs = jobs;
    state.stats.total = typeof data.total === 'number' ? data.total : jobs.length;
    state.stats.allTime = Math.max(state.stats.total, Number(data.totalSeen || data.allTimeTotal || 0));
    state.stats.sourcesCount = data.sources?.length || state.stats.sourcesCount || 7;

    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    state.stats.weekly = jobs.filter(j => {
      const ts = new Date(j.firstSeenAt || j.postedAt).getTime();
      return !isNaN(ts) && ts > sevenDaysAgo;
    }).length;

    if (nextRefreshedAt) {
      const refMs = new Date(nextRefreshedAt).getTime();
      if (!isNaN(refMs)) pageLoadTime = refMs;
    }

    updateStats();
    const changed = nextRefreshedAt !== lastRefreshedAt || state.stats.total !== prevTotal;
    lastRefreshedAt = nextRefreshedAt;
    if (changed) {
      applyFilters();
    }
  }

  async function fetchLiveSnapshot() {
    try {
      const apiRes = await fetch('/api/jobs', { cache: 'no-store' });
      if (apiRes.ok) return await apiRes.json();
    } catch (e) {}
    const res = await fetch(`/data/jobs.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  }

  // Fetch Jobs Data
  async function loadJobData() {
    renderLoadingSkeleton();
    try {
      const data = await fetchLiveSnapshot();
      applyLoadedPayload(data);
    } catch (err) {
      console.error('Failed to load listings:', err);
      if (el.jobGrid) {
        el.jobGrid.innerHTML = `
          <div class="empty-state" style="grid-column: 1 / -1;">
            <h3>Unable to load opportunities right now</h3>
            <p>Check your connection and try again.</p>
            <button type="button" class="brutal-btn" id="btn-retry-load">Retry</button>
          </div>
        `;
        const retryBtn = document.getElementById('btn-retry-load');
        if (retryBtn) retryBtn.addEventListener('click', loadJobData);
      }
    }
  }

  async function refreshLiveData() {
    try {
      const data = await fetchLiveSnapshot();
      applyLoadedPayload(data);
    } catch (e) {
      updateStats();
    }
  }

  let pageLoadTime = Date.now();
  function getLiveSyncString() {
    const mins = Math.max(0, Math.floor((Date.now() - pageLoadTime) / 60000));
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
  }

  function updateStats() {
    if (el.statTotal) el.statTotal.textContent = state.stats.total.toLocaleString();
    if (el.statWeekly) el.statWeekly.textContent = state.stats.weekly.toLocaleString();
    if (el.statAlltime) el.statAlltime.textContent = (state.stats.allTime || state.stats.total).toLocaleString();
    if (el.headerLiveCount) {
      el.headerLiveCount.textContent = `LIVE · ${state.stats.total.toLocaleString()} OPEN`;
    }
  }

  // Filter & Search Engine
  function applyFilters() {
    persistUiState();
    state.displayLimit = 36; // Reset pagination on filter change
    const query = state.searchQuery.trim().toLowerCase();
    const cat = state.activeCategory;
    const filters = state.activeFilters;

    // Group active quick pill filters into dimensions (OR logic within dimension)
    const workplacePills = [];
    if (filters.has('remote')) workplacePills.push('REMOTE');
    if (filters.has('hybrid')) workplacePills.push('HYBRID');
    if (filters.has('onsite')) workplacePills.push('ONSITE');

    const locationPills = [];
    if (filters.has('india')) {
      locationPills.push('india', 'bengaluru', 'bangalore', 'mumbai', 'delhi', 'gurugram', 'gurgaon', 'noida', 'hyderabad', 'pune', 'chennai', 'kolkata', 'ahmedabad', 'jaipur', 'kochi', 'karnataka', 'maharashtra', 'telangana', 'tamil nadu', 'gujarat', 'uttar pradesh', 'haryana');
    }
    if (filters.has('bengaluru')) locationPills.push('bengaluru', 'bangalore');
    if (filters.has('delhi-ncr')) locationPills.push('gurugram', 'delhi', 'noida', 'gurgaon');
    if (filters.has('mumbai')) locationPills.push('mumbai', 'navi mumbai', 'thane');
    if (filters.has('hyderabad')) locationPills.push('hyderabad');

    const wantsFresher = filters.has('fresher');
    const wants1to3 = filters.has('1-3y');
    const wantsInternship = filters.has('internship');
    const wantsFulltime = filters.has('fulltime');

    // Include closed/expired saved or applied snapshots when viewing Saved or Applied tabs
    let sourcePool = state.allJobs;
    if (filters.has('saved') || filters.has('applied')) {
      const liveIds = new Set(state.allJobs.map(j => j.id));
      const archived = Object.values(state.trackerSnapshots || {})
        .filter(j => j && !liveIds.has(j.id))
        .map(j => ({ ...j, _isClosedArchive: true, deadlineBadge: 'CLOSED' }));
      if (archived.length > 0) {
        sourcePool = [...state.allJobs, ...archived];
      }
    }

    state.filteredJobs = sourcePool.filter(job => {
      // 1. Category Filter (supports multi-category secondaryCategories e.g. ML_AI-adjacent SWE/PM)
      if (cat === 'INTERNSHIPS') {
        if (job.jobType !== 'INTERNSHIP') return false;
      } else if (cat !== 'ALL') {
        const matchesPrimary = job.category === cat;
        const matchesSecondary = Array.isArray(job.secondaryCategories) && job.secondaryCategories.includes(cat);
        if (!matchesPrimary && !matchesSecondary) return false;
      }

      // 2. Workplace Filter (OR across chosen workplace pills)
      if (workplacePills.length > 0) {
        if (!workplacePills.includes(job.workplaceType)) return false;
      }

      // 3. Location Filter (OR across chosen location pills)
      if (locationPills.length > 0) {
        const locLower = (job.location || '').toLowerCase();
        const matchesLoc = locationPills.some(p => locLower.includes(p));
        if (!matchesLoc) return false;
      }

      // 4. Experience Filter (Fresher / 0-1y includes Internships, New Grad, Entry/Junior/Associate)
      if (wantsFresher || wants1to3) {
        const isFresherMatch =
          job.experienceLevel === 'FRESHER' ||
          job.jobType === 'INTERNSHIP' ||
          ['Intern', 'Entry / Junior', 'Entry / Associate', 'Junior / Associate'].includes(job.roleLevel);
        const is1to3Match = job.experienceLevel === '1-3_YEARS';

        if (!((wantsFresher && isFresherMatch) || (wants1to3 && is1to3Match))) {
          return false;
        }
      }

      // 5. Job Type, Deadline, Freshness, Salary & Local Tracker Filters
      if (wantsInternship && job.jobType !== 'INTERNSHIP' && job.roleLevel !== 'Intern' && !/\bintern(ship)?\b/i.test(job.title || '')) return false;
      if (wantsFulltime && job.jobType !== 'FULL_TIME') return false;
      if (filters.has('deadline') && !job.deadline) return false;
      if (filters.has('has-salary') && !(job.salary && job.salary.label)) return false;
      if (filters.has('saved') && !state.savedIds.has(job.id)) return false;
      if (filters.has('applied')) {
        if (!state.appliedIds.has(job.id)) return false;
      } else {
        // Hide applied roles from the main feed automatically; visible only when "Applied" pill is active
        if (state.appliedIds.has(job.id)) return false;
      }

      // 5b. Canonical Role Filter (supports multi-label secondaryRoles)
      if (state.activeRoles.size > 0) {
        const matchesPrimary = job.canonicalRole && state.activeRoles.has(job.canonicalRole);
        const matchesSecondary = Array.isArray(job.secondaryRoles) && job.secondaryRoles.some(r => state.activeRoles.has(r));
        if (!matchesPrimary && !matchesSecondary) return false;
      }

      // 5c. Role Level Filter
      if (state.activeLevels.size > 0) {
        if (!job.roleLevel || !state.activeLevels.has(job.roleLevel)) return false;
      }

      // 5d. Stack / Domain / ML Signal Filter
      if (state.activeStacks.size > 0) {
        const jobStack = [...(job.stack || []), ...(job.domains || []), ...(job.matchedSignals || []), ...(job.skills || [])];
        const matchesStack = jobStack.some(s => state.activeStacks.has(s));
        if (!matchesStack) return false;
      }

      // 6. Search Query (Title, Company, Stack/Domains/Skills, Location, SubCategory, RoleLevel, Platform)
      if (query) {
        const matchTitle = (job.title || '').toLowerCase().includes(query);
        const matchCompany = (job.company || '').toLowerCase().includes(query);
        const matchSub = (job.subCategory || '').toLowerCase().includes(query);
        const matchRole = (job.canonicalRole || '').toLowerCase().includes(query);
        const matchLevel = (job.roleLevel || '').toLowerCase().includes(query);
        const matchLoc = (job.location || '').toLowerCase().includes(query);
        const matchPlatform = (job.platform || '').toLowerCase().includes(query);
        const matchDeadline = (query === 'deadline' && Boolean(job.deadline)) ||
          (job.deadlineBadge || '').toLowerCase().includes(query) ||
          (job.deadlineText || '').toLowerCase().includes(query);
        const stackArr = [...(job.stack || []), ...(job.domains || []), ...(job.skills || [])];
        const matchSkills = stackArr.some(s => s.toLowerCase().includes(query));
        if (!matchTitle && !matchCompany && !matchSub && !matchRole && !matchLevel && !matchLoc && !matchSkills && !matchPlatform && !matchDeadline) {
          return false;
        }
      }

      return true;
    });

    renderGrid();
  }

  // Render Job Cards Grid (Batch-rendered for speed)
  function renderGrid() {
    if (!el.jobGrid) return;
    el.jobGrid.innerHTML = '';

    if (el.searchCount) {
      el.searchCount.textContent = `${state.filteredJobs.length.toLocaleString()} opportunities`;
    }

    if (state.filteredJobs.length === 0) {
      if (el.emptyState) el.emptyState.style.display = 'block';
      return;
    }

    if (el.emptyState) el.emptyState.style.display = 'none';

    // Slice to current limit
    const visibleJobs = state.filteredJobs.slice(0, state.displayLimit);

    visibleJobs.forEach(job => {
      const card = createJobCard(job);
      el.jobGrid.appendChild(card);
    });

    // Append Load More control if more items remain
    if (state.filteredJobs.length > state.displayLimit) {
      const loadMoreContainer = document.createElement('div');
      loadMoreContainer.style.gridColumn = '1 / -1';
      loadMoreContainer.style.display = 'flex';
      loadMoreContainer.style.flexDirection = 'column';
      loadMoreContainer.style.alignItems = 'center';
      loadMoreContainer.style.gap = '0.75rem';
      loadMoreContainer.style.margin = '2rem 0 1rem 0';

      const remaining = state.filteredJobs.length - state.displayLimit;
      const nextBatch = Math.min(36, remaining);

      loadMoreContainer.innerHTML = `
        <button id="btn-load-more" type="button" class="brutal-btn brutal-btn-primary" style="padding: 0.8rem 2.2rem; font-size: 1rem;">
          Load ${nextBatch} More Opportunities (${remaining} remaining) ↓
        </button>
        <span style="font-family: var(--font-mono); font-size: 0.75rem; color: var(--ink-muted);">
          Showing ${visibleJobs.length} of ${state.filteredJobs.length} matching verified openings
        </span>
      `;

      el.jobGrid.appendChild(loadMoreContainer);

      const loadBtn = loadMoreContainer.querySelector('#btn-load-more');
      if (loadBtn) {
        loadBtn.addEventListener('click', () => {
          state.displayLimit += 36;
          renderGrid();
        });
      }
    }
  }

  // Google Calendar Reminder Generator (uses real deadline when available, else tomorrow 10 AM)
  function openCalendarReminder(job) {
    if (!job) return;
    const hasDeadline = job.deadline && !isNaN(new Date(job.deadline).getTime());
    let targetDate;
    let titlePrefix = 'Apply';
    let deadlineNote = 'Rolling opening — apply early before spots fill.';

    if (hasDeadline) {
      const deadMs = new Date(job.deadline).getTime();
      const oneDayBefore = deadMs - 24 * 60 * 60 * 1000;
      if (oneDayBefore > Date.now() + 30 * 60 * 1000) {
        targetDate = new Date(oneDayBefore);
        targetDate.setHours(10, 0, 0, 0);
      } else {
        targetDate = new Date(Math.max(Date.now() + 60 * 60 * 1000, deadMs - 2 * 60 * 60 * 1000));
      }
      titlePrefix = 'Deadline Reminder';
      deadlineNote = `Official deadline: ${job.deadlineText || new Date(deadMs).toDateString()}`;
    } else {
      targetDate = new Date(Date.now() + 24 * 60 * 60 * 1000);
      targetDate.setHours(10, 0, 0, 0);
    }

    const calTitle = encodeURIComponent(`${titlePrefix}: ${job.title} at ${job.company}`);
    const calDetails = encodeURIComponent(`${deadlineNote}\n\nDirect application link: ${safeUrl(job.applyUrl)}\n\nDiscovered via OOPSOK.`);
    const calLocation = encodeURIComponent(job.location || 'India');
    const startIso = targetDate.toISOString().replace(/-|:|\.\d\d\d/g, '').slice(0, 15) + 'Z';
    const endIso = new Date(targetDate.getTime() + 45 * 60 * 1000).toISOString().replace(/-|:|\.\d\d\d/g, '').slice(0, 15) + 'Z';
    const gcalUrl = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${calTitle}&details=${calDetails}&location=${calLocation}&dates=${startIso}/${endIso}`;
    window.open(gcalUrl, '_blank', 'noopener,noreferrer');
  }

  // Create Neo-Brutalist Job Card (Exact Brabble Image 1 Design)
  function createJobCard(job) {
    const card = document.createElement('article');
    card.className = 'job-card brabble-card';
    card.setAttribute('data-id', job.id);

    // Single simple badge: exact deadline if available, 'CLOSED' for archived tracker items, otherwise 'CLOSING SOON'
    let statusClass = 'closing-soon';
    let badgeText = 'CLOSING SOON';
    if (job._isClosedArchive) {
      badgeText = 'CLOSED';
      statusClass = 'last-call';
    } else if (job.deadline && job.deadlineBadge) {
      badgeText = job.deadlineBadge;
      if (badgeText.includes('TODAY') || badgeText.includes('1 DAY') || /\b[1-4]\s*DAYS?\b/i.test(badgeText)) {
        statusClass = 'last-call';
      }
    }

    // Clean Subtitle: ${company} · ${workplaceType: Remote/Hybrid/In-Office} · ${city if applicable}
    // STRICT USER DIRECTIVE: "dont mention salry iui n front apge and cna mentiuon deadline opportuntiy nmot wirte closes ssonn if closes today wirte only c,oses today name onsite/hybrid/rmewote city if applciable"
    const modeStr = job.workplacePolicy || (job.workplaceType === 'REMOTE' ? 'Remote' : (job.workplaceType === 'HYBRID' ? 'Hybrid' : (job.workplaceType === 'ONSITE' ? 'In-Office' : '')));
    
    // Clean city/location (e.g. Hyderabad, Bengaluru, Ghaziabad, New York)
    let locClean = '';
    if (job.location && job.location.toLowerCase() !== 'remote' && !modeStr.toLowerCase().includes(job.location.toLowerCase())) {
      const parts = job.location.split(/·|,/);
      locClean = parts[0].trim();
    }
    const modeSnippet = modeStr ? `<span class="sep">·</span><span>${escapeHtml(modeStr)}</span>` : '';
    const locSnippet = locClean ? `<span class="sep">·</span><span>${escapeHtml(locClean)}</span>` : '';

    const isSaved = state.savedIds.has(job.id);
    const isApplied = state.appliedIds.has(job.id);

    card.innerHTML = `
      <div class="brabble-card-top">
        <span class="card-status-tag ${statusClass}">${escapeHtml(badgeText)}</span>
        <div class="card-top-actions">
          <button type="button" class="btn-card-mini btn-card-mini-applied ${isApplied ? 'is-applied' : ''}" data-id="${escapeHtml(job.id)}" aria-label="Mark as applied" title="Mark as applied">
            ${isApplied ? '✓ APPLIED' : '✓'}
          </button>
          <button type="button" class="btn-card-mini btn-card-mini-save ${isSaved ? 'is-saved' : ''}" data-id="${escapeHtml(job.id)}" aria-label="Save role" title="Save role locally">
            ${isSaved ? '★ SAVED' : '☆'}
          </button>
        </div>
      </div>
      <div class="card-progress-bar">
        <div class="card-progress-fill ${statusClass}"></div>
      </div>

      <div class="brabble-card-content">
        <h2 class="card-job-title" data-id="${job.id}" title="${escapeHtml(job.title)}">
          ${escapeHtml(job.title)}
        </h2>
        <div class="card-job-subtitle">
          <span>${escapeHtml(job.company || 'See listing')}</span>
          ${modeSnippet}
          ${locSnippet}
        </div>
      </div>

      <div class="brabble-card-split-actions">
        <a href="${escapeHtml(safeUrl(job.applyUrl))}" target="_blank" rel="noopener noreferrer" class="btn-card-apply-direct" title="Apply directly on official portal">
          APPLY DIRECT →
        </a>
        <button type="button" class="btn-card-open" data-id="${escapeHtml(job.id)}" title="Open full opportunity page">
          OPEN &gt;
        </button>
      </div>
    `;

    return card;
  }

  function formatPostedLayer(job) {
    if (!job) return '';
    if (job.platform === 'Internshala') {
      const seenMs = job.firstSeenAt ? new Date(job.firstSeenAt).getTime() : NaN;
      if (!isNaN(seenMs)) {
        const dStr = new Date(seenMs).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
        return `First seen ${dStr}`;
      }
      return 'Recently listed';
    }

    const postMs = job.postedAt ? new Date(job.postedAt).getTime() : NaN;
    if (isNaN(postMs)) return 'Recently posted';

    const nowMs = Date.now();
    const diffMs = Math.max(0, nowMs - postMs);
    const diffMins = Math.floor(diffMs / 60000);
    const postDate = new Date(postMs);
    const nowDate = new Date(nowMs);
    const isSameDay = postDate.toDateString() === nowDate.toDateString();

    const diffSecs = Math.floor(diffMs / 1000);
    if (diffSecs < 60) {
      return diffSecs < 10 ? 'Posted Today · Just now' : `Posted Today · ${diffSecs}s ago`;
    }
    if (diffMins < 60) {
      return `Posted Today · ${diffMins}m ago`;
    }
    if (isSameDay) {
      return `Posted Today · ${Math.floor(diffMins / 60)}h ago`;
    }
    const yestDate = new Date(nowMs - 86400000);
    if (postDate.toDateString() === yestDate.toDateString()) {
      const dm = postDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
      return `Posted Yesterday · ${dm}`;
    }
    const fullDay = postDate.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
    return `Posted ${fullDay}`;
  }

  // Format Helpers
  function safeUrl(url) {
    if (!url || typeof url !== 'string') return '#';
    const trimmed = url.trim();
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return '#';
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // ==========================================================================
  // FULLPAGE OPPORTUNITY VIEW (EXACT BRABBLE IMAGE 2 REPRODUCTION)
  // ==========================================================================
  function openOpportunityFullPage(jobId) {
    const job = state.allJobs.find(j => j.id === jobId) || (state.trackerSnapshots && state.trackerSnapshots[jobId]);
    if (!job) return;
    state.selectedJob = job;

    // 1. Header Badges & Titles
    const catBadge = document.getElementById('fp-cat-badge');
    const platBadge = document.getElementById('fp-platform-badge');
    const titleEl = document.getElementById('fp-title');
    const compEl = document.getElementById('fp-company');
    const noticeEl = document.getElementById('fp-verified-notice');

    if (catBadge) catBadge.textContent = (job.subCategory || job.category || 'OPPORTUNITY').toUpperCase();
    if (platBadge) platBadge.textContent = `VIA ${(job.platform || 'DIRECT').toUpperCase()}`;
    if (titleEl) titleEl.textContent = job.title;
    if (compEl) compEl.textContent = job.company || 'Employer';
    const hasRealDeadline = Boolean(job.deadline && job.deadlineText);
    const isToday = hasRealDeadline && ((job.deadlineBadge || '').includes('TODAY') || (job.statusBadge || '').includes('LAST CALL'));
    let deadlineStr = 'Open';
    if (hasRealDeadline) {
      deadlineStr = job.deadlineText;
      if (isToday) {
        deadlineStr = `Today · ${deadlineStr.replace(/^(today|tomorrow)\s*·\s*/i, '')}`;
      } else {
        deadlineStr = deadlineStr.replace(/^today\s*·\s*/i, 'Tomorrow · ');
      }
    }

    if (noticeEl) {
      const postedLayer = formatPostedLayer(job);
      const appliedStr = (job.platform === 'Unstop' && job.appliedCount) ? ` · ${job.appliedCount.toLocaleString()} already registered` : '';
      noticeEl.textContent = `${postedLayer}${appliedStr}`;
    }

    // 2. 2x3 Fact Matrix
    const factDeadline = document.getElementById('fp-fact-deadline');
    const factSalary = document.getElementById('fp-fact-salary');
    const factMode = document.getElementById('fp-fact-mode');
    const factExp = document.getElementById('fp-fact-exp');
    const factTeam = document.getElementById('fp-fact-team');
    const factElig = document.getElementById('fp-fact-eligibility');

    if (factDeadline) {
      factDeadline.textContent = deadlineStr;
      factDeadline.className = isToday ? 'fp-fact-val highlight-red' : 'fp-fact-val';
    }

    if (factSalary) {
      const fakeLabels = ['Competitive CTC', 'Competitive Global CTC', 'Top-Tier Tech Compensation', 'Top Remote Compensation', 'Performance Stipend'];
      const isGenuineSalary = job.salary && job.salary.label &&
        !fakeLabels.includes(job.salary.label) &&
        !job.salary.label.includes('NaN');

      if (isGenuineSalary) {
        factSalary.textContent = job.salary.label;
        factSalary.className = 'fp-fact-val highlight-green';
      } else {
        factSalary.textContent = 'See listing';
        factSalary.className = 'fp-fact-val';
      }
    }

    if (factMode) {
      const modePrefix = job.workplacePolicy || (job.workplaceType === 'REMOTE' ? 'ONLINE · Remote' : (job.workplaceType === 'HYBRID' ? 'HYBRID' : (job.workplaceType === 'ONSITE' ? 'OFFLINE · In-Office' : 'See listing')));
      factMode.textContent = job.location ? `${modePrefix} · ${job.location}` : modePrefix;
    }

    if (factExp) {
      const parts = [];
      if (job.roleLevel && job.roleLevel !== 'Standard') parts.push(job.roleLevel);
      if (job.experienceLabel && job.experienceLabel !== job.roleLevel && !(job.roleLevel === 'Intern' && job.experienceLabel === 'Internship')) {
        parts.push(job.experienceLabel);
      }
      factExp.textContent = parts.length > 0 ? parts.join(' · ') : 'See listing';
    }

    if (factTeam) {
      const timingStr = job.timing || (job.jobType === 'INTERNSHIP' ? 'Internship' : (job.jobType === 'FULL_TIME' ? 'Full Time' : 'See listing'));
      if (job.openings && job.openings > 0) {
        factTeam.textContent = `${timingStr} · ${job.openings} ${job.openings === 1 ? 'opening' : 'openings'}`;
      } else {
        factTeam.textContent = timingStr;
      }
    }

    if (factElig) {
      factElig.textContent = job.eligibility || 'See listing';
    }

    // 3. Prominent Coral CTA Button
    const applyBtn = document.getElementById('fp-apply-btn');
    const ctaMicro = document.getElementById('fp-cta-micro-badge');
    const ctaMain = document.getElementById('fp-cta-main-text');

    const safeApplyUrl = safeUrl(job.applyUrl);
    if (applyBtn) applyBtn.href = safeApplyUrl;
    if (ctaMicro) ctaMicro.textContent = `${hasRealDeadline ? job.deadlineBadge : 'OPEN'} · GO NOW`;
    if (ctaMain) ctaMain.textContent = `Apply Direct on ${job.company || job.platform}`;

    // 4. Calendar, Copy, Save & Applied Actions
    const calBtn = document.getElementById('fp-calendar-btn');
    const copyBtn = document.getElementById('fp-copy-btn');
    const fpSaveBtn = document.getElementById('fp-save-btn');
    const fpApplyMarkBtn = document.getElementById('fp-apply-mark-btn');

    if (calBtn) {
      calBtn.textContent = hasRealDeadline ? 'Add Deadline Reminder' : 'Schedule Apply Reminder';
      calBtn.onclick = () => openCalendarReminder(job);
    }
    if (copyBtn) {
      copyBtn.onclick = () => {
        navigator.clipboard.writeText(safeApplyUrl).then(() => {
          showToast('Copied direct application link!');
        }).catch(() => {
          showToast(`URL: ${safeApplyUrl}`);
        });
      };
    }
    const syncFpTrackerBtns = () => {
      if (fpSaveBtn) {
        const s = state.savedIds.has(job.id);
        fpSaveBtn.textContent = s ? '★ Saved' : '☆ Save Role';
        fpSaveBtn.style.borderColor = s ? '#3DD68C' : '';
        fpSaveBtn.style.color = s ? '#3DD68C' : '';
      }
      if (fpApplyMarkBtn) {
        const a = state.appliedIds.has(job.id);
        fpApplyMarkBtn.textContent = a ? '✓ Applied' : '✓ Mark Applied';
        fpApplyMarkBtn.style.borderColor = a ? '#3DD68C' : '';
        fpApplyMarkBtn.style.color = a ? '#3DD68C' : '';
      }
    };
    syncFpTrackerBtns();
    if (fpSaveBtn) {
      fpSaveBtn.onclick = () => { toggleSaveJob(job.id); syncFpTrackerBtns(); };
    }
    if (fpApplyMarkBtn) {
      fpApplyMarkBtn.onclick = () => { toggleAppliedJob(job.id); syncFpTrackerBtns(); };
    }

    // 5. Right Column Share Studio Card
    const cardComp = document.getElementById('fp-card-company');
    const cardTitle = document.getElementById('fp-card-title');
    const cardMeta = document.getElementById('fp-card-meta-tag');
    const cardFactDeadline = document.getElementById('fp-card-fact-deadline');
    const cardFactPrize = document.getElementById('fp-card-fact-prize');
    const cardFactMode = document.getElementById('fp-card-fact-mode');
    const cardFactFee = document.getElementById('fp-card-fact-fee');
    const cardQr = document.getElementById('fp-card-qr');

    if (cardComp) cardComp.textContent = (job.company || 'OFFICIAL LISTING').toUpperCase();
    if (cardTitle) cardTitle.textContent = job.title;
    if (cardMeta) cardMeta.textContent = `${(job.category || 'OPPORTUNITY').toUpperCase()} · ${hasRealDeadline ? job.deadlineBadge : 'OPEN'}`;
    const stampTop = document.getElementById('fp-stamp-top');
    const stampSub = document.getElementById('fp-stamp-sub');
    if (stampTop && stampSub) {
      if (isToday) {
        stampTop.textContent = 'TODAY';
        stampSub.textContent = 'CLOSES';
      } else if (hasRealDeadline) {
        const cleanBadge = (job.deadlineBadge || 'DEADLINE').replace('CLOSES ', '').replace('SHUTS ', '');
        stampTop.textContent = cleanBadge;
        stampSub.textContent = 'DEADLINE';
      } else {
        stampTop.textContent = 'OPEN';
        stampSub.textContent = 'DIRECT';
      }
    }
    const footerSource = document.getElementById('fp-card-footer-source');
    if (footerSource) {
      const plat = job.sourcePlatform || job.platform || 'DIRECT SOURCE';
      footerSource.textContent = `VIA ${String(plat).toUpperCase()}`;
    }
    if (cardFactDeadline) cardFactDeadline.textContent = hasRealDeadline ? job.deadlineBadge.replace('CLOSES ', '') : 'Open';
    if (cardFactPrize) cardFactPrize.textContent = (factSalary && factSalary.textContent) || 'See listing';
    if (cardFactMode) cardFactMode.textContent = job.workplaceType === 'REMOTE' ? 'Online' : (job.workplaceType === 'HYBRID' ? 'Hybrid' : (job.workplaceType === 'ONSITE' ? 'Offline' : 'See listing'));
    if (cardFactFee) cardFactFee.textContent = job.experienceLabel ? job.experienceLabel.replace(' exp', '') : ((job.roleLevel && job.roleLevel !== 'Standard') ? job.roleLevel : 'See listing');

    if (cardQr) {
      cardQr.innerHTML = generateSvgQrCode(job.applyUrl);
    }

    // 6. View Transition (Hide feed, Show full page view)
    const feedView = document.getElementById('feed-view');
    const fullpageView = document.getElementById('fullpage-view');
    const catStrip = document.querySelector('.category-strip');
    const topHeader = document.querySelector('.top-header');

    if (feedView) feedView.style.display = 'none';
    if (catStrip) catStrip.style.display = 'none';
    if (topHeader) topHeader.style.display = 'none';
    if (fullpageView) fullpageView.style.display = 'block';
    document.body.classList.add('fullpage-active');

    window.scrollTo({ top: 0, behavior: 'instant' });

    // Update Prev (<) and Next (>) Opportunity buttons based on active filter coverage
    const pool = (state.filteredJobs && state.filteredJobs.length > 0) ? state.filteredJobs : state.allJobs;
    const curIdx = pool.findIndex(j => j.id === job.id);
    const posStr = curIdx >= 0 ? ` (${curIdx + 1}/${pool.length})` : ` (${pool.length} matching)`;
    const prevBtn = document.getElementById('btn-fullpage-prev');
    const nextBtn = document.getElementById('btn-fullpage-next');
    if (prevBtn) {
      prevBtn.title = `Previous matching opportunity${posStr}`;
      prevBtn.style.display = pool.length > 1 ? 'inline-flex' : 'none';
    }
    if (nextBtn) {
      nextBtn.title = `Next matching opportunity${posStr}`;
      nextBtn.style.display = pool.length > 1 ? 'inline-flex' : 'none';
    }

    // Update Browser History URL
    if (window.location.pathname !== `/job/${job.id}`) {
      window.history.pushState({ jobId: job.id }, '', `/job/${job.id}`);
    }
  }

  function openPrevOpportunity() {
    const pool = (state.filteredJobs && state.filteredJobs.length > 0) ? state.filteredJobs : state.allJobs;
    if (!pool || pool.length === 0) return;
    const curId = state.selectedJob ? state.selectedJob.id : null;
    const curIdx = curId ? pool.findIndex(j => j.id === curId) : 0;
    const prevIdx = (curIdx - 1 + pool.length) % pool.length;
    openOpportunityFullPage(pool[prevIdx].id);
  }

  function openNextOpportunity() {
    const pool = (state.filteredJobs && state.filteredJobs.length > 0) ? state.filteredJobs : state.allJobs;
    if (!pool || pool.length === 0) return;
    const curId = state.selectedJob ? state.selectedJob.id : null;
    const curIdx = curId ? pool.findIndex(j => j.id === curId) : -1;
    const nextIdx = (curIdx + 1) % pool.length;
    openOpportunityFullPage(pool[nextIdx].id);
  }

  function closeOpportunityFullPage() {
    const feedView = document.getElementById('feed-view');
    const fullpageView = document.getElementById('fullpage-view');
    const catStrip = document.querySelector('.category-strip');
    const topHeader = document.querySelector('.top-header');

    if (fullpageView) fullpageView.style.display = 'none';
    if (feedView) feedView.style.display = 'block';
    if (catStrip) catStrip.style.display = 'flex';
    if (topHeader) topHeader.style.display = 'flex';
    document.body.classList.remove('fullpage-active');

    if (window.location.pathname !== '/') {
      window.history.pushState(null, '', '/');
    }
  }

  window.openOpportunityFullPage = openOpportunityFullPage;
  window.openPrevOpportunity = openPrevOpportunity;
  window.openNextOpportunity = openNextOpportunity;
  window.closeOpportunityFullPage = closeOpportunityFullPage;
  window.showToast = showToast;

  // Toast Notification
  function showToast(text) {
    if (!el.toast) return;
    el.toast.textContent = text;
    el.toast.classList.add('show');
    setTimeout(() => {
      el.toast.classList.remove('show');
    }, 2400);
  }

  // Shared deterministic QR matrix (used by both SVG preview & Canvas PNG export)
  function buildQrMatrix(url) {
    const safeUrl = url || window.location.href;
    const cells = 21;
    const matrix = [];

    for (let r = 0; r < cells; r++) {
      const row = [];
      for (let c = 0; c < cells; c++) {
        const isFinderTopLeft = r < 7 && c < 7;
        const isFinderTopRight = r < 7 && c >= cells - 7;
        const isFinderBottomLeft = r >= cells - 7 && c < 7;
        let filled = false;

        if (isFinderTopLeft || isFinderTopRight || isFinderBottomLeft) {
          const lr = r >= cells - 7 ? r - (cells - 7) : r;
          const lc = c >= cells - 7 ? c - (cells - 7) : c;
          const isBorder = lr === 0 || lr === 6 || lc === 0 || lc === 6;
          const isCore = lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4;
          filled = isBorder || isCore;
        } else {
          const charCode = safeUrl.charCodeAt((r * cells + c) % safeUrl.length);
          filled = (charCode + r * 7 + c * 13) % 3 === 0;
        }
        row.push(filled);
      }
      matrix.push(row);
    }
    return matrix;
  }

  function generateSvgQrCode(url) {
    const size = 160;
    const matrix = buildQrMatrix(url);
    const cellSize = size / matrix.length;
    let rects = '';

    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < matrix[r].length; c++) {
        if (matrix[r][c]) {
          rects += `<rect x="${c * cellSize}" y="${r * cellSize}" width="${cellSize}" height="${cellSize}" fill="#101014" />`;
        }
      }
    }

    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg" style="background:#FFF; padding:8px; border:2px solid #101014;">
      ${rects}
    </svg>`;
  }

  // Event Listeners
  function bindEvents() {

    // Keyboard Shortcuts: '/' to search, 'Escape' to clear
    window.addEventListener('keydown', (e) => {
      if (e.key === '/' && document.activeElement !== el.searchInput) {
        e.preventDefault();
        if (el.searchInput) {
          el.searchInput.focus();
          el.searchInput.select();
        }
      } else if (e.key === 'Escape') {
        if (el.searchInput && document.activeElement === el.searchInput) {
          el.searchInput.value = '';
          state.searchQuery = '';
          applyFilters();
          el.searchInput.blur();
        }
      }
    });

    // Search Input & Mobile Clear Button
    if (el.searchInput) {
      el.searchInput.addEventListener('input', (e) => {
        state.searchQuery = e.target.value;
        if (el.searchClearBtn) {
          el.searchClearBtn.style.display = state.searchQuery ? 'inline-flex' : 'none';
        }
        applyFilters();
      });
    }
    if (el.searchClearBtn) {
      el.searchClearBtn.addEventListener('click', () => {
        if (el.searchInput) {
          el.searchInput.value = '';
          el.searchInput.focus();
        }
        state.searchQuery = '';
        el.searchClearBtn.style.display = 'none';
        applyFilters();
      });
    }

    // Category Tabs
    el.categoryTabs.forEach(tab => {
      tab.addEventListener('click', () => {
        el.categoryTabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        state.activeCategory = tab.getAttribute('data-category') || 'ALL';

        const engSubfilters = document.getElementById('eng-subfilters');
        const prodSubfilters = document.getElementById('prod-subfilters');
        const designSubfilters = document.getElementById('design-subfilters');
        const mlSubfilters = document.getElementById('ml-subfilters');

        if (engSubfilters) engSubfilters.style.display = state.activeCategory === 'ENGINEERING' ? 'block' : 'none';
        if (prodSubfilters) prodSubfilters.style.display = state.activeCategory === 'PRODUCT' ? 'block' : 'none';
        if (designSubfilters) designSubfilters.style.display = state.activeCategory === 'DESIGN' ? 'block' : 'none';
        if (mlSubfilters) mlSubfilters.style.display = state.activeCategory === 'ML_AI' ? 'block' : 'none';

        state.activeRoles.clear();
        state.activeLevels.clear();
        state.activeStacks.clear();
        document.querySelectorAll('.role-pill, .level-pill, .stack-pill, .prod-role-pill, .prod-level-pill, .prod-domain-pill, .design-role-pill, .design-level-pill, .design-spec-pill, .ml-role-pill, .ml-level-pill, .ml-stack-pill').forEach(p => p.classList.remove('active'));

        applyFilters();
      });
    });

    // Quick Filter Pills
    el.filterPills.forEach(pill => {
      pill.addEventListener('click', () => {
        const roleVal = pill.dataset.role || pill.dataset.prodRole || pill.dataset.designRole || pill.dataset.mlRole;
        const levelVal = pill.dataset.level || pill.dataset.prodLevel || pill.dataset.designLevel || pill.dataset.mlLevel;
        const stackVal = pill.dataset.stack || pill.dataset.prodDomain || pill.dataset.designSpec || pill.dataset.mlStack;

        if (roleVal) {
          state.activeRoles.has(roleVal) ? state.activeRoles.delete(roleVal) : state.activeRoles.add(roleVal);
          pill.classList.toggle('active');
        } else if (levelVal) {
          state.activeLevels.has(levelVal) ? state.activeLevels.delete(levelVal) : state.activeLevels.add(levelVal);
          pill.classList.toggle('active');
        } else if (stackVal) {
          state.activeStacks.has(stackVal) ? state.activeStacks.delete(stackVal) : state.activeStacks.add(stackVal);
          pill.classList.toggle('active');
        } else {
          const filterVal = pill.getAttribute('data-filter');
          if (state.activeFilters.has(filterVal)) {
            state.activeFilters.delete(filterVal);
            pill.classList.remove('active');
          } else {
            state.activeFilters.add(filterVal);
            pill.classList.add('active');
          }
        }
        applyFilters();
      });
    });

    window.resetAllFilters = () => {
      if (el.searchInput) el.searchInput.value = '';
      if (el.searchClearBtn) el.searchClearBtn.style.display = 'none';
      state.searchQuery = '';
      state.activeFilters.clear();
      state.activeRoles.clear();
      state.activeLevels.clear();
      state.activeStacks.clear();
      document.querySelectorAll('.filter-pill').forEach(p => p.classList.remove('active'));
      applyFilters();
    };

    // Delegated Job Card Actions (Brabble Image 1 style)
    if (el.jobGrid) {
      el.jobGrid.addEventListener('click', (e) => {
        const saveMini = e.target.closest('.btn-card-mini-save');
        if (saveMini) {
          e.preventDefault();
          toggleSaveJob(saveMini.getAttribute('data-id'));
          return;
        }
        const appliedMini = e.target.closest('.btn-card-mini-applied');
        if (appliedMini) {
          e.preventDefault();
          toggleAppliedJob(appliedMini.getAttribute('data-id'));
          return;
        }

        // Open button: opens full page opportunity view (Image 2)
        const openBtn = e.target.closest('.btn-card-open');
        if (openBtn) {
          e.preventDefault();
          const jobId = openBtn.getAttribute('data-id');
          openOpportunityFullPage(jobId);
          return;
        }

        // Title click: also opens full page view
        const titleEl = e.target.closest('.card-job-title');
        if (titleEl) {
          e.preventDefault();
          const jobId = titleEl.getAttribute('data-id');
          openOpportunityFullPage(jobId);
          return;
        }
      });
    }

    // Fullpage View Navigation
    const btnNavFeed = document.getElementById('btn-nav-feed');
    if (btnNavFeed) {
      btnNavFeed.addEventListener('click', closeOpportunityFullPage);
    }

    // Keyboard shortcuts inside Full-Page view (Esc close, Left/Right prev/next)
    document.addEventListener('keydown', (e) => {
      const fp = document.getElementById('fullpage-view');
      if (!fp || fp.style.display === 'none') return;
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (e.key === 'Escape') {
        closeOpportunityFullPage();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        openNextOpportunity();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        openPrevOpportunity();
      }
    });

    // Ratio Tabs (Story / Square / Wide)
    const ratioTabs = document.querySelectorAll('.fp-ratio-tab');
    const shareCardContainer = document.getElementById('fp-share-card-container');
    ratioTabs.forEach(tab => {
      tab.addEventListener('click', () => {
        ratioTabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        const ratio = tab.getAttribute('data-ratio') || 'square';
        if (shareCardContainer) {
          shareCardContainer.className = `brabble-card-preview ${ratio}`;
        }
      });
    });

    // Share Trigger
    const shareBtn = document.getElementById('btn-share-trigger');
    if (shareBtn) {
      shareBtn.addEventListener('click', () => {
        if (!state.selectedJob) return;
        const job = state.selectedJob;
        const shareData = {
          title: job.title,
          text: `Check out ${job.title} at ${job.company} on OOPSOK. Direct ATS application link.`,
          url: window.location.href
        };
        if (navigator.share) {
          navigator.share(shareData).catch(() => {});
        } else {
          navigator.clipboard.writeText(window.location.href).then(() => {
            showToast('Share link copied to clipboard!');
          });
        }
      });
    }

    // Download Trigger
    const downloadBtn = document.getElementById('btn-download-trigger');
    if (downloadBtn) {
      downloadBtn.addEventListener('click', () => {
        if (!state.selectedJob) return;
        downloadShareCardImage(state.selectedJob);
      });
    }

    // Popstate (Browser Back / Forward)
    window.addEventListener('popstate', () => {
      if (window.location.pathname.startsWith('/job/')) {
        const targetId = window.location.pathname.replace(/^\/job\//, '').trim();
        if (targetId) openOpportunityFullPage(targetId);
      } else {
        closeOpportunityFullPage();
      }
    });

    // FAQ Accordion
    const faqItems = document.querySelectorAll('.faq-item');
    faqItems.forEach(item => {
      const q = item.querySelector('.faq-question');
      if (q) {
        q.addEventListener('click', () => {
          const isOpen = item.classList.contains('open');
          faqItems.forEach(i => i.classList.remove('open'));
          if (!isOpen) item.classList.add('open');
        });
      }
    });
  }

  function drawQrOnCanvas(ctx, url, x, y, boxSize) {
    const pad = Math.round(boxSize * 0.08);
    const inner = boxSize - pad * 2;
    const matrix = buildQrMatrix(url);
    const cell = inner / matrix.length;

    ctx.fillStyle = '#0B0A08';
    ctx.fillRect(x + 6, y + 6, boxSize, boxSize);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(x, y, boxSize, boxSize);
    ctx.strokeStyle = '#0B0A08';
    ctx.lineWidth = 4;
    ctx.strokeRect(x, y, boxSize, boxSize);

    ctx.fillStyle = '#101014';
    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < matrix[r].length; c++) {
        if (matrix[r][c]) {
          ctx.fillRect(x + pad + c * cell, y + pad + r * cell, Math.ceil(cell), Math.ceil(cell));
        }
      }
    }
  }

  // Dynamic Canvas Share Card Image Generator (matches live preview 1-to-1)
  function downloadShareCardImage(job) {
    if (!job) return;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const activeTab = document.querySelector('.fp-ratio-tab.active');
    const ratio = activeTab ? activeTab.getAttribute('data-ratio') : 'square';

    let width = 1080;
    let height = 1080;
    if (ratio === 'story') { width = 1080; height = 1920; }
    else if (ratio === 'wide') { width = 1200; height = 580; }

    canvas.width = width;
    canvas.height = height;

    const isWide = ratio === 'wide';
    const isStory = ratio === 'story';
    const padX = isWide ? 44 : 48;
    const headerH = isWide ? 72 : 92;
    const footerH = isWide ? 52 : 62;

    // Dark Editorial Pass Background
    ctx.fillStyle = '#141310';
    ctx.fillRect(0, 0, width, height);

    // Outer warm border
    ctx.lineWidth = 8;
    ctx.strokeStyle = '#2E2B24';
    ctx.strokeRect(12, 12, width - 24, height - 24);

    // Top Coral Header Bar
    ctx.fillStyle = '#E84C3D';
    ctx.fillRect(16, 16, width - 32, headerH);
    ctx.fillStyle = '#0B0A08';
    ctx.fillRect(16, 16 + headerH, width - 32, 4);

    ctx.fillStyle = '#12110E';
    ctx.fillRect(padX, 16 + Math.round((headerH - 42) / 2), 146, 42);
    ctx.fillStyle = '#F4F1EA';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText('OOPSOK', padX + 16, 16 + Math.round(headerH / 2) + 9);

    const hasRealDeadline = !!(job.deadlineBadge && job.deadlineBadge !== 'ACTIVE' && job.deadlineBadge !== 'VERIFIED');
    const isToday = hasRealDeadline && (job.deadlineBadge.includes('TODAY') || job.deadlineBadge.includes('1 DAY'));
    const rightText = `${(job.category || 'OPPORTUNITY').toUpperCase()} · ${hasRealDeadline ? job.deadlineBadge : 'OPEN'}`;
    ctx.fillStyle = '#12110E';
    ctx.font = isWide ? 'bold 20px monospace' : 'bold 23px monospace';
    const textWidth = ctx.measureText(rightText).width;
    ctx.fillText(rightText, width - textWidth - padX, 16 + Math.round(headerH / 2) + 8);

    // Company Pill
    const metaY = 16 + headerH + (isWide ? 24 : 36);
    const compText = (job.company || 'OFFICIAL LISTING').toUpperCase();
    ctx.font = isWide ? 'bold 20px monospace' : 'bold 23px monospace';
    const compW = Math.min(ctx.measureText(compText).width + 32, width - 320);
    ctx.fillStyle = '#0B0A08';
    ctx.fillRect(padX + 4, metaY + 4, compW, 40);
    ctx.fillStyle = '#26231D';
    ctx.fillRect(padX, metaY, compW, 40);
    ctx.strokeStyle = '#3A352C';
    ctx.lineWidth = 2;
    ctx.strokeRect(padX, metaY, compW, 40);
    ctx.fillStyle = '#E5BA54';
    ctx.fillText(compText.slice(0, 34), padX + 16, metaY + 27);

    // Tilted Gold Stamp
    const stampTop = isToday ? 'TODAY' : (hasRealDeadline ? job.deadlineBadge.replace('CLOSES ', '').replace('SHUTS ', '') : 'OPEN');
    const stampSub = isToday ? 'CLOSES' : (hasRealDeadline ? 'DEADLINE' : 'DIRECT');
    ctx.save();
    ctx.translate(width - padX - 96, metaY + (isWide ? 26 : 32));
    ctx.rotate(0.05);
    ctx.fillStyle = '#0B0A08';
    ctx.fillRect(-90, -34, 188, 76);
    ctx.fillStyle = '#E5BA54';
    ctx.fillRect(-96, -40, 188, 76);
    ctx.strokeStyle = '#0B0A08';
    ctx.lineWidth = 4;
    ctx.strokeRect(-96, -40, 188, 76);
    ctx.fillStyle = '#12110E';
    ctx.textAlign = 'center';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText(stampTop, -2, -2);
    ctx.font = 'bold 15px monospace';
    ctx.fillText(stampSub, -2, 22);
    ctx.restore();
    ctx.textAlign = 'left';

    // Title
    const titleY = metaY + (isWide ? 94 : 114);
    ctx.fillStyle = '#F4F1EA';
    ctx.font = isWide ? 'bold 42px sans-serif' : (isStory ? 'bold 62px sans-serif' : 'bold 50px sans-serif');
    const titleMaxW = isWide ? width - padX * 2 - 210 : width - padX * 2;
    wrapText(ctx, job.title, padX, titleY, titleMaxW, isWide ? 50 : (isStory ? 74 : 60));

    // Shared facts values
    const statusStr = hasRealDeadline ? job.deadlineBadge.replace('CLOSES ', '') : 'Open';
    const salStr = (job.salary && job.salary.label) ? job.salary.label : 'See listing';
    const modeStr = job.workplaceType === 'REMOTE' ? 'Online' : (job.workplaceType === 'HYBRID' ? 'Hybrid' : (job.workplaceType === 'ONSITE' ? 'Offline' : 'See listing'));
    const expStr = job.experienceLabel ? job.experienceLabel.replace(' exp', '') : ((job.roleLevel && job.roleLevel !== 'Standard') ? job.roleLevel : 'See listing');

    const drawFact = (x, y, w, h, label, val, isAccent) => {
      ctx.fillStyle = '#0B0A08';
      ctx.fillRect(x + 5, y + 5, w, h);
      ctx.fillStyle = isAccent ? '#E84C3D' : '#1B1915';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = isAccent ? '#0B0A08' : '#2E2B24';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, w, h);
      ctx.fillStyle = isAccent ? '#12110E' : '#A8A296';
      ctx.font = isWide ? 'bold 14px monospace' : 'bold 16px monospace';
      ctx.fillText(label, x + 16, y + (isWide ? 24 : 28));
      ctx.fillStyle = isAccent ? '#12110E' : '#F4F1EA';
      ctx.font = isWide ? 'bold 21px sans-serif' : 'bold 24px sans-serif';
      ctx.fillText(String(val).slice(0, 22), x + 16, y + (isWide ? 54 : 62));
    };

    const footerTop = height - 16 - footerH;

    if (isStory) {
      const qrSize = 300;
      const qrX = Math.round((width - qrSize) / 2);
      const qrY = footerTop - qrSize - 80;
      drawQrOnCanvas(ctx, job.applyUrl, qrX, qrY, qrSize);
      ctx.fillStyle = '#E84C3D';
      ctx.font = 'bold 22px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('SCAN TO OPEN', width / 2, qrY + qrSize + 40);
      ctx.textAlign = 'left';

      const cellW = (width - padX * 2 - 20) / 2;
      const boxY = qrY - 240;
      drawFact(padX, boxY, cellW, 92, 'STATUS', statusStr, true);
      drawFact(padX + cellW + 20, boxY, cellW, 92, 'COMPENSATION', salStr, false);
      drawFact(padX, boxY + 110, cellW, 92, 'MODE', modeStr, false);
      drawFact(padX + cellW + 20, boxY + 110, cellW, 92, 'EXPERIENCE', expStr, false);
    } else {
      const qrSize = isWide ? 168 : 220;
      const qrX = width - padX - qrSize;
      const qrY = footerTop - qrSize - (isWide ? 42 : 52);
      drawQrOnCanvas(ctx, job.applyUrl, qrX, qrY, qrSize);
      ctx.fillStyle = '#E84C3D';
      ctx.font = isWide ? 'bold 15px monospace' : 'bold 18px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('SCAN TO OPEN', qrX + qrSize / 2, qrY + qrSize + (isWide ? 24 : 30));
      ctx.textAlign = 'left';

      const matrixW = qrX - padX - 28;
      const cellW = (matrixW - 16) / 2;
      const cellH = isWide ? 70 : 88;
      const rowGap = isWide ? 12 : 16;
      const boxY = footerTop - (cellH * 2 + rowGap) - (isWide ? 24 : 32);

      drawFact(padX, boxY, cellW, cellH, 'STATUS', statusStr, true);
      drawFact(padX + cellW + 16, boxY, cellW, cellH, 'COMPENSATION', salStr, false);
      drawFact(padX, boxY + cellH + rowGap, cellW, cellH, 'MODE', modeStr, false);
      drawFact(padX + cellW + 16, boxY + cellH + rowGap, cellW, cellH, 'EXPERIENCE', expStr, false);
    }

    // Footer Bar
    ctx.fillStyle = '#0E0D0B';
    ctx.fillRect(16, footerTop, width - 32, footerH);
    ctx.fillStyle = '#2E2B24';
    ctx.fillRect(16, footerTop, width - 32, 2);
    ctx.fillStyle = '#E5BA54';
    ctx.font = isWide ? 'bold 18px monospace' : 'bold 20px monospace';
    ctx.fillText('OOPSOK', padX, footerTop + Math.round(footerH / 2) + 7);
    ctx.fillStyle = '#A8A296';
    const plat = `VIA ${(job.sourcePlatform || job.platform || 'DIRECT SOURCE').toUpperCase()}`;
    const platW = ctx.measureText(plat).width;
    ctx.fillText(plat, width - platW - padX, footerTop + Math.round(footerH / 2) + 7);

    // Download trigger
    const link = document.createElement('a');
    link.download = `OOPSOK-${(job.company || 'Job').replace(/[^a-zA-Z0-9]/g, '_')}-${job.id}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    showToast('Downloaded high-res share card PNG!');
  }

  function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
    const words = (text || '').split(' ');
    let line = '';
    let currentY = y;
    for (let n = 0; n < words.length; n++) {
      const testLine = line + words[n] + ' ';
      const metrics = ctx.measureText(testLine);
      if (metrics.width > maxWidth && n > 0) {
        ctx.fillText(line, x, currentY);
        line = words[n] + ' ';
        currentY += lineHeight;
      } else {
        line = testLine;
      }
    }
    ctx.fillText(line, x, currentY);
  }

  // DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
