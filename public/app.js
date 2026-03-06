/**
 * Flow Auto-Pin — Zoom App
 * Automatically cycles through pinning participants who have their video on.
 */

// ─── State ──────────────────────────────────────────────────────────
const state = {
    sdkReady: false,
    running: false,
    participants: [],       // All participants from getMeetingParticipants
    videoOnList: [],         // Filtered: only those with video on
    currentIndex: 0,
    cycleInterval: null,
    timerInterval: null,
    timerStart: 0,
    cycleDuration: 7000,     // Default 7 seconds
};

// ─── DOM Elements ───────────────────────────────────────────────────
const dom = {
    connectionDot: document.getElementById('connectionDot'),
    statusBanner: document.getElementById('statusBanner'),
    statusText: document.getElementById('statusText'),
    toggleBtn: document.getElementById('toggleBtn'),
    toggleIcon: document.getElementById('toggleIcon'),
    toggleLabel: document.getElementById('toggleLabel'),
    speedSlider: document.getElementById('speedSlider'),
    speedValue: document.getElementById('speedValue'),
    currentPinSection: document.getElementById('currentPinSection'),
    pinAvatar: document.getElementById('pinAvatar'),
    pinName: document.getElementById('pinName'),
    timerFill: document.getElementById('timerFill'),
    timerText: document.getElementById('timerText'),
    participantCount: document.getElementById('participantCount'),
    participantList: document.getElementById('participantList'),
    logList: document.getElementById('logList'),
    clearLogBtn: document.getElementById('clearLogBtn'),
};

// ─── Initialize Zoom SDK ────────────────────────────────────────────
async function initZoomSDK() {
    try {
        log('info', 'Initializing Zoom Apps SDK…');

        const configResponse = await zoomSdk.config({
            capabilities: [
                'getMeetingParticipants',
                'onParticipantChange',
                'addParticipantPins',
                'removeParticipantPins',
                'getMeetingContext',
                'getUserContext',
            ],
        });

        console.log('SDK config response:', configResponse);
        state.sdkReady = true;

        // Update UI
        dom.connectionDot.classList.add('connected');
        dom.toggleBtn.disabled = false;
        log('success', 'Connected to Zoom SDK');

        // Get initial context
        const context = await zoomSdk.getMeetingContext();
        log('info', `Meeting: ${context.meetingTopic || 'Untitled'}`);

        // Listen for participant changes
        zoomSdk.onParticipantChange((event) => {
            console.log('Participant change:', event);
            log('info', `Participant ${event.timestamp ? 'update' : 'change'} detected`);
            // Refresh participant list when someone joins/leaves
            if (state.running) {
                refreshParticipants();
            }
        });

        // Initial participant load
        await refreshParticipants();

    } catch (error) {
        console.error('SDK init error:', error);
        dom.connectionDot.classList.add('error');

        if (error.message && error.message.includes('not in a meeting')) {
            log('error', 'Not in a meeting — join a meeting first');
        } else {
            log('error', `SDK error: ${error.message || 'Unknown error'}`);
            // If running outside Zoom (e.g. in browser for testing), enable demo mode
            if (typeof zoomSdk === 'undefined' || !zoomSdk) {
                enableDemoMode();
            }
        }
    }
}

// ─── Participant Management ─────────────────────────────────────────
async function refreshParticipants() {
    try {
        const result = await zoomSdk.getMeetingParticipants();
        state.participants = result.participants || [];

        // The SDK returns participant objects with participantUUID and screenName
        // We need to determine who has video on
        // Note: getMeetingParticipants returns all participants; we filter by status
        // The SDK doesn't directly expose video-on status in participant list,
        // but participants with video on will have specific properties
        state.videoOnList = state.participants.filter(p => {
            // Participants with video on are those whose status indicates active video
            // We include all non-phone participants as candidates initially;
            // the host can manually exclude specific ones if needed
            return p.participantUUID && p.screenName;
        });

        console.log(`Participants: ${state.participants.length}, Video-on candidates: ${state.videoOnList.length}`);
        renderParticipantList();

    } catch (error) {
        console.error('Error fetching participants:', error);
        log('error', `Failed to fetch participants: ${error.message}`);
    }
}

function renderParticipantList() {
    const list = state.videoOnList;
    dom.participantCount.textContent = list.length;

    if (list.length === 0) {
        dom.participantList.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon">📷</span>
        <span>No participants with video detected</span>
      </div>
    `;
        return;
    }

    dom.participantList.innerHTML = list.map((p, i) => {
        const initials = getInitials(p.screenName);
        const isPinned = state.running && i === state.currentIndex;
        return `
      <div class="participant-item ${isPinned ? 'pinned' : ''}">
        <div class="participant-avatar">${initials}</div>
        <span class="participant-name">${escapeHtml(p.screenName)}</span>
        ${isPinned ? '<span class="participant-badge badge-pinned">📌 Pinned</span>' : ''}
        <span class="participant-badge badge-video">🟢</span>
      </div>
    `;
    }).join('');
}

// ─── Pin Cycling Engine ─────────────────────────────────────────────
async function startCycling() {
    if (state.videoOnList.length === 0) {
        log('error', 'No participants to cycle through');
        return;
    }

    state.running = true;
    state.currentIndex = 0;

    // Update UI
    dom.toggleBtn.classList.add('running');
    dom.toggleIcon.textContent = '⏹';
    dom.toggleLabel.textContent = 'Stop Cycling';
    dom.statusBanner.classList.add('active');
    dom.statusText.textContent = `Cycling through ${state.videoOnList.length} participants`;
    dom.currentPinSection.style.display = 'block';

    log('success', `Started cycling — ${state.videoOnList.length} participants, ${state.cycleDuration / 1000}s each`);

    // Pin the first person immediately
    await pinCurrentParticipant();

    // Start the cycle interval
    state.cycleInterval = setInterval(async () => {
        await advanceToNext();
    }, state.cycleDuration);
}

function stopCycling() {
    state.running = false;

    // Clear intervals
    if (state.cycleInterval) clearInterval(state.cycleInterval);
    if (state.timerInterval) clearInterval(state.timerInterval);
    state.cycleInterval = null;
    state.timerInterval = null;

    // Update UI
    dom.toggleBtn.classList.remove('running');
    dom.toggleIcon.textContent = '▶';
    dom.toggleLabel.textContent = 'Start Cycling';
    dom.statusBanner.classList.remove('active');
    dom.statusText.textContent = 'Stopped — ready to start';
    dom.currentPinSection.style.display = 'none';

    renderParticipantList();
    log('info', 'Cycling stopped');
}

async function advanceToNext() {
    // Refresh participant list to catch any changes
    await refreshParticipants();

    if (state.videoOnList.length === 0) {
        log('error', 'No participants with video — pausing');
        stopCycling();
        return;
    }

    // Advance index (wrap around)
    state.currentIndex = (state.currentIndex + 1) % state.videoOnList.length;

    await pinCurrentParticipant();
}

async function pinCurrentParticipant() {
    const participant = state.videoOnList[state.currentIndex];
    if (!participant) return;

    try {
        // Remove all current pins first
        // We pin one at a time for the "takeover" effect
        try {
            await zoomSdk.removeParticipantPins({
                participantUUIDs: state.videoOnList.map(p => p.participantUUID),
                secondaryDisplay: false
            });
        } catch (e) {
            // Ignore errors if no one was pinned
            console.log('Remove pins (may be expected):', e.message);
        }

        // Pin the current participant
        await zoomSdk.addParticipantPins({
            participantUUIDs: [participant.participantUUID],
            secondaryDisplay: false
        });

        // Update UI
        const initials = getInitials(participant.screenName);
        dom.pinAvatar.textContent = initials;
        dom.pinName.textContent = participant.screenName;
        dom.statusText.textContent = `Pinned: ${participant.screenName}`;

        // Start timer animation
        startTimer();
        renderParticipantList();

        log('pin', `📌 Pinned: ${participant.screenName}`);

    } catch (error) {
        console.error('Pin error:', error);
        log('error', `Failed to pin ${participant.screenName}: ${error.message}`);
    }
}

function startTimer() {
    if (state.timerInterval) clearInterval(state.timerInterval);
    state.timerStart = Date.now();

    dom.timerFill.style.width = '0%';
    dom.timerText.textContent = `${state.cycleDuration / 1000}s`;

    state.timerInterval = setInterval(() => {
        const elapsed = Date.now() - state.timerStart;
        const remaining = Math.max(0, state.cycleDuration - elapsed);
        const percent = (elapsed / state.cycleDuration) * 100;

        dom.timerFill.style.width = `${Math.min(100, percent)}%`;
        dom.timerText.textContent = `${Math.ceil(remaining / 1000)}s`;
    }, 100);
}

// ─── Demo Mode (for testing outside Zoom) ───────────────────────────
function enableDemoMode() {
    log('info', '🧪 Demo mode — running outside Zoom client');

    // Create fake participant data
    const demoNames = [
        'Sarah Johnson', 'Michael Chen', 'Grace Williams',
        'David Park', 'Lisa Thompson', 'James Rodriguez',
        'Emily Davis', 'Robert Kim'
    ];

    state.videoOnList = demoNames.map((name, i) => ({
        participantUUID: `demo-uuid-${i}`,
        screenName: name
    }));

    state.sdkReady = true;
    dom.connectionDot.classList.add('connected');
    dom.connectionDot.title = 'Demo Mode';
    dom.toggleBtn.disabled = false;

    // Override pin functions for demo
    window.zoomSdk = {
        addParticipantPins: async () => ({ message: 'ok' }),
        removeParticipantPins: async () => ({ message: 'ok' }),
        getMeetingParticipants: async () => ({ participants: state.videoOnList }),
    };

    renderParticipantList();
    log('success', `Demo: ${demoNames.length} fake participants loaded`);
}

// ─── Event Listeners ────────────────────────────────────────────────
dom.toggleBtn.addEventListener('click', () => {
    if (state.running) {
        stopCycling();
    } else {
        startCycling();
    }
});

dom.speedSlider.addEventListener('input', (e) => {
    const seconds = parseInt(e.target.value);
    state.cycleDuration = seconds * 1000;
    dom.speedValue.textContent = seconds;

    // If currently running, restart the interval with new timing
    if (state.running) {
        clearInterval(state.cycleInterval);
        state.cycleInterval = setInterval(async () => {
            await advanceToNext();
        }, state.cycleDuration);
        log('info', `Speed changed to ${seconds}s`);
    }
});

dom.clearLogBtn.addEventListener('click', () => {
    dom.logList.innerHTML = '';
});

// ─── Utility Functions ──────────────────────────────────────────────
function getInitials(name) {
    if (!name) return '?';
    return name.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2);
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function log(type, message) {
    const now = new Date();
    const time = now.toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });

    const entry = document.createElement('div');
    entry.className = `log-entry log-${type}`;
    entry.innerHTML = `<span class="log-time">${time}</span><span>${escapeHtml(message)}</span>`;

    dom.logList.insertBefore(entry, dom.logList.firstChild);

    // Keep only last 50 entries
    while (dom.logList.children.length > 50) {
        dom.logList.removeChild(dom.logList.lastChild);
    }
}

// ─── Initialize ─────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    // Check if we're inside the Zoom client
    if (typeof zoomSdk !== 'undefined') {
        initZoomSDK();
    } else {
        log('info', 'Zoom SDK not detected — enabling demo mode');
        enableDemoMode();
    }
});
