import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { AuthProvider } from '../../client/src/context/AuthContext.jsx';
import { PreferencesProvider } from '../../client/src/context/PreferencesContext.jsx';
import { ToastProvider } from '../../client/src/context/ToastContext.jsx';
import { AppRoutes } from '../../client/src/routes/AppRoutes.jsx';
import { getDb } from '../../client/src/storage/indexedDB.js';
import { E1Engine, NETWORK_QUALITY, SYNC_MODES } from '../../client/src/engines/e1/index.js';
import { E2Engine } from '../../client/src/engines/e2/index.js';
import { RgaEngine } from '../../server/src/engines/e3/index.js';
import { E4ClientEngine, MESSAGE_TYPES, encodeMessage, decodeMessage } from '../../client/src/engines/e4/index.js';

function renderFullApp(initialRoute) {
  return render(
    <PreferencesProvider>
      <ToastProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={[initialRoute]}>
            <AppRoutes />
          </MemoryRouter>
        </AuthProvider>
      </ToastProvider>
    </PreferencesProvider>,
  );
}

function jsonResponse(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('End-to-End Frontend Editor <-> E1/E2/E3/E4 Pipeline & Offline Recovery', () => {
  const docId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const mockUser = {
    id: 'u-pipeline',
    name: 'Ketan Shinde',
    email: 'ketan@collabdocs.dev',
    createdAt: '2026-11-17T04:00:00.000Z',
    updatedAt: '2026-11-17T04:00:00.000Z',
  };

  it('A, B, C, D & H. executes the full editor pipeline online, switches to offline on network disconnect, persists edits in IndexedDB opLog, survives offline page reload, and syncs on reconnect', async () => {
    const user = userEvent.setup();
    let isNetworkOnline = true;
    let storedServerDoc = {
      id: docId,
      ownerId: mockUser.id,
      ownerName: mockUser.name,
      title: 'Hybrid Architecture Notes',
      content: 'Phase 1',
      preview: 'Phase 1',
      contentLength: 7,
      permission: 'owner',
      createdAt: '2026-11-17T04:00:00.000Z',
      updatedAt: '2026-11-17T04:00:00.000Z',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      if (!isNetworkOnline) {
        throw new TypeError('Failed to fetch');
      }
      const path = String(url);
      const method = init.method || 'GET';

      if (path.includes('/api/health')) {
        return jsonResponse(200, { status: 'ok', database: 'sqlite', time: new Date().toISOString() });
      }
      if (path.includes('/api/blob')) {
        return new Response(new Uint8Array(20480), { status: 200 });
      }
      if (path.endsWith('/api/auth/me')) {
        return jsonResponse(200, {
          user: mockUser,
          session: { expiresAt: '2026-12-31T00:00:00.000Z' },
        });
      }
      if (path.includes(`/api/documents/${docId}`)) {
        if (method === 'GET') {
          return jsonResponse(200, { document: storedServerDoc });
        }
        if (method === 'PUT' || method === 'PATCH') {
          const body = JSON.parse(init.body);
          storedServerDoc = {
            ...storedServerDoc,
            ...body,
            updatedAt: new Date().toISOString(),
          };
          return jsonResponse(200, { document: storedServerDoc });
        }
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
    });

    // --- 1. Open document while ONLINE ---
    const firstRender = renderFullApp(`/documents/${docId}`);

    const titleInput = await screen.findByLabelText(/document title/i);
    expect(titleInput).toHaveValue('Hybrid Architecture Notes');

    // Verify E1 automatic probing runs and updates real network status in UI, and active users bar shows usernames
    await waitFor(() => {
      const netStatus = screen.getByTestId('e1-network-status');
      expect(netStatus).toHaveTextContent(/Network: Good/i);
      expect(netStatus).toHaveTextContent(/Mode: Full Real-Time/i);
      expect(netStatus).toHaveTextContent(/Endpoint: local/i);
      const usersList = screen.getByTestId('active-users-list');
      expect(usersList).toHaveTextContent(/Ketan Shinde/i);
      expect(usersList).toHaveTextContent(/\(You\)/i);
    });

    // Trigger a local edit in CodeMirror via the formatting toolbar ("H1" prefixes line with "# ")
    await user.click(screen.getByTitle('Heading 1'));

    await waitFor(() => {
      expect(screen.getByTestId('char-count')).toHaveTextContent('9 characters'); // "# Phase 1"
    });

    // Confirm E3 generated operations and E2 persisted them in IndexedDB opLog
    const db = await getDb();
    let opLogRecords = await db.getAllFromIndex('opLog', 'byDocId', docId);
    expect(opLogRecords.length).toBeGreaterThanOrEqual(9); // 7 seed ops + 2 new ops ('#', ' ')

    // --- 2. Disconnect from the internet (OFFLINE EDITING) ---
    isNetworkOnline = false;
    await act(async () => {
      window.dispatchEvent(new Event('offline'));
    });

    await waitFor(() => {
      const netStatus = screen.getByTestId('e1-network-status');
      expect(netStatus).toHaveTextContent(/Network: Offline/i);
      expect(netStatus).toHaveTextContent(/Mode: Local Queue Only/i);
      expect(netStatus).toHaveTextContent(/Endpoint: none/i);
    });

    // Edit while offline: click Quote toolbar button (prefixes line with "> ")
    await user.click(screen.getByTitle('Quote'));
    await waitFor(() => {
      expect(screen.getByTestId('char-count')).toHaveTextContent('11 characters'); // "> # Phase 1"
    });

    // Click Save while offline -> saves locally in IndexedDB with "Saved locally (offline)" status
    await user.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => {
      expect(screen.getByTestId('save-status')).toHaveTextContent(/saved locally \(offline\)/i);
    });

    // Verify pending operations are queued in E2
    await waitFor(() => {
      expect(screen.getByTestId('e2-pending-count')).not.toHaveTextContent('Pending ops: 0');
    });

    opLogRecords = await db.getAllFromIndex('opLog', 'byDocId', docId);
    expect(opLogRecords.length).toBe(11); // 7 seed + 2 ('# ') + 2 ('> ')

    // --- 3. Reload / Reopen application while STILL OFFLINE ---
    firstRender.unmount();

    const secondRender = renderFullApp(`/documents/${docId}`);

    // AuthContext restores user from IndexedDB and EditorPage recovers document + E2 opLog into E3!
    const recoveredTitle = await screen.findByLabelText(/document title/i);
    expect(recoveredTitle).toHaveValue('Hybrid Architecture Notes');
    await waitFor(() => {
      expect(screen.getByTestId('char-count')).toHaveTextContent('11 characters'); // "> # Phase 1"
      expect(screen.getByTestId('save-status')).toHaveTextContent(/saved locally \(offline\)/i);
    });

    // --- 4. Reconnect to the network ---
    isNetworkOnline = true;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    // E1 detects recovery -> transitions back to Good -> EditorPage syncs snapshot to server -> Pending ops resets to 0
    await waitFor(() => {
      expect(screen.getByTestId('e1-network-status')).toHaveTextContent(/Network: Good/i);
      expect(screen.getByTestId('save-status')).toHaveTextContent(/^Saved$/i);
      expect(screen.getByTestId('e2-pending-count')).toHaveTextContent('Pending ops: 0');
    });
    expect(storedServerDoc.content).toBe('> # Phase 1');

    secondRender.unmount();
  });

  it('E. changes actual transmission behavior across GOOD (immediate), LOW (coalesced delta batch), and OFFLINE (queued only) modes', async () => {
    const docKey = 'doc-adaptive-behavior';
    const e3 = new RgaEngine({ docId: docKey, siteId: 'siteBehavior' });
    const e2 = new E2Engine({ userId: 'u-behavior' });
    const e1 = new E1Engine({
      e2Engine: e2,
      initialClassification: NETWORK_QUALITY.GOOD,
      cloudServerUrl: null,
    });

    const sentFrames = [];
    let coalesceCallback = null;

    const fakeWs = {
      readyState: 1,
       listeners: {},
      addEventListener(evt, fn) {
        this.listeners[evt] = fn;
      },
      send(frame) {
        sentFrames.push(decodeMessage(frame));
      },
      close() {
        this.readyState = 3;
      },
    };

    const e4 = new E4ClientEngine({
      docId: docKey,
      rgaEngine: e3,
      e2Engine: e2,
      e1Engine: e1,
      userId: 'u-behavior',
      deltaCoalesceWindowMs: 300,
      wsFactory: () => fakeWs,
      setTimer: (fn) => {
        coalesceCallback = fn;
        return 101;
      },
      clearTimer: () => {
        coalesceCallback = null;
      },
    });

    await e4.connect();
    fakeWs.listeners.open();
    // Simulate server confirming room join
    await fakeWs.listeners.message({
      data: encodeMessage(MESSAGE_TYPES.CONNECTION_STATUS, {
        docId: docKey,
        payload: { status: 'joined', permission: 'owner', serverId: 'local', serverVV: {} },
      }),
    });
    sentFrames.length = 0; // clear initial JOIN + SYNC_REQ frames

    // 1. GOOD mode (Full Real-Time): every single edit transmits a DELTA frame immediately
    await e4.handleLocalInsert(0, 'A');
    expect(sentFrames).toHaveLength(1);
    expect(sentFrames[0].type).toBe(MESSAGE_TYPES.DELTA);
    expect(sentFrames[0].payload.ops).toHaveLength(1);

    // Acknowledge 'A' and wait for async ACK processing to complete
    const ackedPromise = new Promise((resolve) => {
      const unsub = e4.on('ackReceived', () => {
        unsub();
        resolve();
      });
    });
    fakeWs.listeners.message({
      data: encodeMessage(MESSAGE_TYPES.ACK, {
        docId: docKey,
        payload: {
          forMsgId: sentFrames[0].msgId,
          acceptedOps: [{ site: 'siteBehavior', seq: 1 }],
          vvAfter: { siteBehavior: 1 },
          accepted: 1,
          duplicates: 0,
        },
      }),
    });
    await ackedPromise;
    sentFrames.length = 0;

    // 2. LOW mode (Delta Sync): rapid edits are coalesced into a single batched DELTA frame
    await e1.recordSample('local', { rttMs: 450, downlinkMbps: 0.5 });
    await e1.recordSample('local', { rttMs: 460, downlinkMbps: 0.5 });
    expect(e1.getStatus().mode).toBe(SYNC_MODES.DELTA);

    await e4.handleLocalInsert(1, 'B');
    await e4.handleLocalInsert(2, 'C');
    await e4.handleLocalInsert(3, 'D');

    // Before coalesce window fires: 0 frames sent on wire, 3 ops safely persisted in E2
    expect(sentFrames).toHaveLength(0);
    expect(await e2.getPendingCount(docKey, 'local')).toBe(3);
    expect(coalesceCallback).toBeTypeOf('function');

    // Coalesce timer fires -> all 3 operations are transmitted together in 1 single DELTA frame!
    await coalesceCallback();
    expect(sentFrames).toHaveLength(1);
    expect(sentFrames[0].type).toBe(MESSAGE_TYPES.DELTA);
    expect(sentFrames[0].payload.ops.map((o) => o.ch)).toEqual(['B', 'C', 'D']);

    // 3. OFFLINE mode (Local Queue Only): zero frames sent; operations queued in E2
    sentFrames.length = 0;
    await e1.handleBrowserOfflineEvent();
    expect(e1.getStatus().mode).toBe(SYNC_MODES.QUEUE);

    await e4.handleLocalInsert(4, 'E');
    expect(sentFrames).toHaveLength(0);
    expect(await e2.getPendingCount(docKey, 'local')).toBe(4); // B, C, D (unacked) + E

    await e4.shutdown();
  });
});
