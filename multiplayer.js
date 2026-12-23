(() => {
  'use strict';

  // PeerJS public signaling + WebRTC data channels: no account or room server needed.
  const params = new URLSearchParams(location.search);
  const state = {
    peer: null,
    connections: new Map(),
    hostConnection: null,
    isHost: false,
    myId: null,
    seats: new Map(),
    connected: false,
    room: (params.get('room') || '').slice(0, 32),
    nick: (params.get('nick') || localStorage.getItem('campus-nick') || '').slice(0, 16),
    color: /^#[0-9a-f]{6}$/i.test(params.get('color') || '')
      ? params.get('color')
      : (localStorage.getItem('campus-color') || '#ff8c42'),
    players: new Map(),
    sendTimer: 0,
    reconnectTimer: 0,
    manualClose: false,
    passengerOf: null,
    passengerVehicleId: null,
    followTimer: 0,
  };

  const css = document.createElement('style');
  css.textContent = `
    #campus-mp{position:fixed;right:12px;top:12px;z-index:9999;font:14px/1.4 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:#fff}
    #campus-mp button{cursor:pointer;border:0;border-radius:999px;padding:9px 14px;background:rgba(15,35,55,.88);color:#fff;box-shadow:0 4px 18px rgba(0,0,0,.25);backdrop-filter:blur(8px)}
    #campus-mp .panel{display:none;width:min(320px,calc(100vw - 24px));margin-top:8px;padding:14px;border-radius:16px;background:rgba(10,25,42,.92);box-shadow:0 10px 32px rgba(0,0,0,.35);backdrop-filter:blur(10px)}
    #campus-mp.open .panel{display:block}
    #campus-mp label{display:block;margin:9px 0 4px;color:#cfe6ff;font-size:12px}
    #campus-mp input{box-sizing:border-box;width:100%;padding:9px 10px;border:1px solid rgba(255,255,255,.18);border-radius:10px;background:rgba(255,255,255,.1);color:#fff;outline:none}
    #campus-mp input[type=color]{height:38px;padding:3px}
    #campus-mp .row{display:flex;gap:8px;margin-top:12px}
    #campus-mp .row button{flex:1;background:#1677ff}
    #campus-mp .row button.secondary{background:rgba(255,255,255,.14)}
    #campus-mp .status{margin-top:10px;color:#b9d8f5;font-size:12px;word-break:break-all}
    #campus-mp .chat{display:none;margin-top:12px;border-top:1px solid rgba(255,255,255,.14);padding-top:10px}
    #campus-mp.connected .chat{display:block}
    #campus-mp .messages{height:110px;overflow:auto;font-size:12px;color:#e8f3ff}
    #campus-mp .messages div{margin:4px 0;word-break:break-word}
    #campus-mp .chatrow{display:flex;gap:6px;margin-top:8px}
    #campus-mp .chatrow input{flex:1}
    #campus-mp .chatrow button{flex:0 0 auto;background:#1677ff}
    @media(max-width:640px){#campus-mp{right:8px;top:8px}#campus-mp>button{padding:8px 11px}}
  `;
  document.head.appendChild(css);

  const root = document.createElement('div');
  root.id = 'campus-mp';
  root.innerHTML = `
    <button id="campus-mp-toggle" type="button">联机</button>
    <div class="panel">
      <strong>一起逛校园</strong>
      <label>昵称</label><input id="campus-mp-nick" maxlength="16" placeholder="输入昵称">
      <label>房间号</label><input id="campus-mp-room" maxlength="32" placeholder="留空自动创建">
      <label>角色颜色</label><input id="campus-mp-color" type="color">
      <div class="row">
        <button id="campus-mp-join" type="button">加入房间</button>
        <button id="campus-mp-copy" class="secondary" type="button">复制邀请</button>
      </div>
      <div class="row"><button id="campus-mp-passenger" class="secondary" type="button">坐附近摩托后座</button></div>
      <div class="row"><button id="campus-mp-leave" class="secondary" type="button">离开房间</button></div>
      <div class="status" id="campus-mp-status">尚未连接</div>
      <div class="chat">
        <div class="messages" id="campus-mp-messages"></div>
        <div class="chatrow"><input id="campus-mp-chat" maxlength="120" placeholder="发一句话"><button id="campus-mp-send" type="button">发送</button></div>
      </div>
    </div>`;
  document.body.appendChild(root);

  const $ = (id) => document.getElementById(id);
  const toggle = $('campus-mp-toggle');
  const nickInput = $('campus-mp-nick');
  const roomInput = $('campus-mp-room');
  const colorInput = $('campus-mp-color');
  const statusEl = $('campus-mp-status');
  const messagesEl = $('campus-mp-messages');
  nickInput.value = state.nick;
  roomInput.value = state.room;
  colorInput.value = state.color;

  function setStatus(text) {
    statusEl.textContent = text;
    toggle.textContent = state.connected ? `联机 · ${state.players.size + 1}人` : '联机';
    root.classList.toggle('connected', state.connected);
  }

  function addMessage(text) {
    const div = document.createElement('div');
    div.textContent = text;
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    while (messagesEl.children.length > 50) messagesEl.firstChild.remove();
  }

  function randomRoom() {
    return 'huawen-' + Math.random().toString(36).slice(2, 8);
  }

  function inviteUrl() {
    const url = new URL(location.href);
    url.searchParams.set('room', state.room || roomInput.value.trim() || randomRoom());
    if (nickInput.value.trim()) url.searchParams.set('nick', nickInput.value.trim().slice(0, 16));
    url.searchParams.set('color', colorInput.value);
    return url.toString();
  }

  function localState() {
    if (!window.CampusApp?.getLocalPlayerState) return null;
    const s = window.CampusApp.getLocalPlayerState();
    return {
      ...s,
      nickname: state.nick || s.nickname || '华文访客',
      avatarColor: state.color || s.avatarColor || '#ff8c42',
    };
  }

  function broadcast(payload, exceptId = null) {
    for (const [id, conn] of state.connections) {
      if (id !== exceptId && conn.open) conn.send(payload);
    }
  }

  function send(payload) {
    if (!state.connected) return;
    if (state.isHost) processHostMessage(state.myId, payload);
    else if (state.hostConnection?.open) state.hostConnection.send(payload);
  }

  function claimSeat(playerId, vehicleId, role) {
    if (!vehicleId || !['driver', 'passenger'].includes(role)) return false;
    let seats = state.seats.get(vehicleId);
    if (!seats) {
      seats = { driver: null, passenger: null };
      state.seats.set(vehicleId, seats);
    }
    if (seats[role] && seats[role] !== playerId) return false;
    for (const other of ['driver', 'passenger']) {
      if (seats[other] === playerId && other !== role) seats[other] = null;
    }
    seats[role] = playerId;
    return true;
  }

  function releaseSeat(playerId) {
    for (const [vehicleId, seats] of state.seats) {
      if (seats.driver === playerId) seats.driver = null;
      if (seats.passenger === playerId) seats.passenger = null;
      if (!seats.driver && !seats.passenger) state.seats.delete(vehicleId);
    }
  }

  function hostPlayer(id, nickname, avatarColor, playerState) {
    return { id, nickname, avatarColor, state: playerState };
  }

  function processHostMessage(fromId, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'join') {
      const player = hostPlayer(fromId, String(msg.nickname || '华文访客').slice(0, 16), msg.avatarColor, msg.state || {});
      if (fromId !== state.myId) {
        const snapshot = [...state.players.values()];
        const self = hostPlayer(state.myId, state.nick, state.color, localState());
        state.connections.get(fromId)?.send({ type: 'snapshot', players: [self, ...snapshot] });
        upsertPlayer(player);
      }
      broadcast({ type: 'join', player }, fromId);
      return;
    }
    if (msg.type === 'state') {
      const existing = state.players.get(fromId);
      const nickname = fromId === state.myId ? state.nick : (existing?.nickname || msg.state?.nickname || '华文访客');
      const avatarColor = fromId === state.myId ? state.color : (existing?.avatarColor || msg.state?.avatarColor);
      const playerState = { ...(msg.state || {}), nickname, avatarColor };
      const vehicle = playerState.vehicle;
      if (vehicle?.id) {
        if (!claimSeat(fromId, vehicle.id, vehicle.role === 'passenger' ? 'passenger' : 'driver')) {
          playerState.isRiding = false;
          playerState.vehicle = null;
          const result = { type: 'seat_result', ok: false, vehicleId: vehicle.id, role: vehicle.role };
          if (fromId === state.myId) handleServerMessage(result);
          else state.connections.get(fromId)?.send(result);
        }
      } else {
        releaseSeat(fromId);
      }
      const player = hostPlayer(fromId, nickname, avatarColor, playerState);
      if (fromId !== state.myId) upsertPlayer(player);
      broadcast({ type: 'state', player }, fromId);
      return;
    }
    if (msg.type === 'chat') {
      const nickname = fromId === state.myId ? state.nick : (state.players.get(fromId)?.nickname || '访客');
      broadcast({ type: 'chat', id: fromId, nickname, text: String(msg.text || '').slice(0, 120) }, fromId);
      return;
    }
    if (msg.type === 'seat_claim') {
      const ok = claimSeat(fromId, String(msg.vehicleId || '').slice(0, 32), msg.role === 'passenger' ? 'passenger' : 'driver');
      const result = { type: 'seat_result', ok, vehicleId: msg.vehicleId, role: msg.role };
      if (fromId === state.myId) handleServerMessage(result);
      else state.connections.get(fromId)?.send(result);
      return;
    }
    if (msg.type === 'seat_release') releaseSeat(fromId);
  }

  function handleServerMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'snapshot') (msg.players || []).forEach(upsertPlayer);
    else if (msg.type === 'join' || msg.type === 'state') upsertPlayer(msg.player);
    else if (msg.type === 'leave') removePlayer(msg.id);
    else if (msg.type === 'chat') addMessage(`${msg.nickname || '访客'}：${msg.text || ''}`);
    else if (msg.type === 'seat_result') {
      if (msg.ok && msg.role === 'passenger' && msg.vehicleId === state.passengerVehicleId) {
        $('campus-mp-passenger').textContent = '离开摩托后座';
        setStatus('已坐上后座，驾驶员负责开车');
        clearInterval(state.followTimer);
        state.followTimer = setInterval(followDriver, 50);
        followDriver();
        sendState();
      } else if (!msg.ok && msg.role === 'passenger') {
        stopPassenger(false);
        setStatus('这辆摩托后座已经有人了');
      }
    } else if (msg.type === 'error') setStatus(msg.message || '联机出错');
  }

  function sendState() {
    const s = localState();
    if (s) send({ type: 'state', state: s });
  }

  function upsertPlayer(player) {
    if (!player?.id || !window.CampusApp) return;
    const known = state.players.has(player.id);
    state.players.set(player.id, player);
    if (known) window.CampusApp.updateRemotePlayer(player.id, player.state || {});
    else window.CampusApp.spawnRemotePlayer(player.id, player.state || {});
    setStatus(`已连接房间 ${state.room}，共 ${state.players.size + 1} 人`);
  }

  function removePlayer(id) {
    state.players.delete(id);
    window.CampusApp?.removeRemotePlayer(id);
    setStatus(`已连接房间 ${state.room}，共 ${state.players.size + 1} 人`);
  }

  function nearestDriver() {
    const me = localState();
    if (!me?.position) return null;
    let best = null;
    for (const player of state.players.values()) {
      const ps = player.state;
      if (!ps?.isRiding || ps.vehicle?.role === 'passenger' || !ps.vehicle?.id || !ps.position) continue;
      const distance = Math.hypot(ps.position.x - me.position.x, ps.position.z - me.position.z);
      if (distance <= 5 && (!best || distance < best.distance)) best = { player, distance };
    }
    return best?.player || null;
  }

  function stopPassenger(notify = true) {
    clearInterval(state.followTimer);
    state.passengerOf = null;
    state.passengerVehicleId = null;
    window.CampusApp?.setLocalPlayerState({ passengerVehicleId: null, action: 'idle' });
    if (notify) send({ type: 'seat_release' });
    $('campus-mp-passenger').textContent = '坐附近摩托后座';
  }

  function followDriver() {
    const driver = state.players.get(state.passengerOf);
    const ps = driver?.state;
    if (!ps?.position || !ps?.isRiding) {
      stopPassenger(true);
      setStatus('驾驶员已下车，你已离开后座');
      return;
    }
    const yaw = ps.rotation?.yaw || 0;
    const back = 0.72;
    window.CampusApp?.setLocalPlayerState({
      passengerVehicleId: state.passengerVehicleId,
      action: 'ride',
      position: {
        x: ps.position.x - Math.sin(yaw) * back,
        y: ps.position.y,
        z: ps.position.z - Math.cos(yaw) * back,
      },
      rotation: { yaw, pitch: 0 },
    });
  }

  function togglePassenger() {
    if (state.passengerOf) {
      stopPassenger(true);
      setStatus('已离开摩托后座');
      sendState();
      return;
    }
    if (!state.connected) {
      setStatus('先加入联机房间，才能坐朋友的摩托');
      return;
    }
    const driver = nearestDriver();
    if (!driver) {
      setStatus('附近 5 米内没有正在骑摩托的朋友');
      return;
    }
    state.passengerOf = driver.id;
    state.passengerVehicleId = driver.state.vehicle.id;
    send({ type: 'seat_claim', vehicleId: state.passengerVehicleId, role: 'passenger' });
    setStatus('正在申请摩托后座…');
  }

  function disconnect(manual = true) {
    state.manualClose = manual;
    clearInterval(state.sendTimer);
    clearTimeout(state.reconnectTimer);
    stopPassenger(false);
    for (const conn of state.connections.values()) { try { conn.close(); } catch {} }
    state.connections.clear();
    if (state.hostConnection) { try { state.hostConnection.close(); } catch {} }
    state.hostConnection = null;
    if (state.peer) { try { state.peer.destroy(); } catch {} }
    state.peer = null;
    state.isHost = false;
    state.myId = null;
    state.seats.clear();
    state.connected = false;
    for (const id of [...state.players.keys()]) removePlayer(id);
    setStatus('尚未连接');
  }

  function connect() {
    if (!window.Peer) {
      setStatus('联机组件加载失败，请刷新页面');
      root.classList.add('open');
      return;
    }
    state.nick = nickInput.value.trim().slice(0, 16) || '华文访客';
    state.room = (roomInput.value.trim() || randomRoom()).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || randomRoom();
    state.color = colorInput.value;
    roomInput.value = state.room;
    localStorage.setItem('campus-nick', state.nick);
    localStorage.setItem('campus-color', state.color);
    window.CampusApp?.setLocalPlayerState({ nickname: state.nick, avatarColor: state.color });
    history.replaceState(null, '', inviteUrl());

    disconnect(false);
    state.manualClose = false;
    setStatus(`正在进入房间 ${state.room}…`);
    const hostId = `jndx-campus-${state.room.toLowerCase()}`;

    const startSending = () => {
      clearInterval(state.sendTimer);
      state.sendTimer = setInterval(sendState, 100);
      send({ type: 'join', nickname: state.nick, avatarColor: state.color, state: localState() });
      sendState();
    };

    const becomeGuest = () => {
      const peer = new Peer();
      state.peer = peer;
      state.isHost = false;
      peer.on('open', (id) => {
        state.myId = id;
        const conn = peer.connect(hostId, { reliable: true });
        state.hostConnection = conn;
        conn.on('open', () => {
          state.connected = true;
          setStatus(`已加入房间 ${state.room}`);
          addMessage('已进入房间');
          startSending();
        });
        conn.on('data', handleServerMessage);
        conn.on('close', () => {
          if (!state.manualClose) setStatus('房主已离开，房间已结束');
          state.connected = false;
        });
        conn.on('error', () => setStatus('连接房主失败，请确认房主还在房间里'));
      });
      peer.on('error', () => setStatus('联机连接失败，请稍后再试'));
    };

    const hostPeer = new Peer(hostId);
    state.peer = hostPeer;
    let hostOpened = false;
    hostPeer.on('open', (id) => {
      hostOpened = true;
      state.myId = id;
      state.isHost = true;
      state.connected = true;
      setStatus(`房间 ${state.room} 已创建，复制邀请发给朋友`);
      addMessage('你是房主，朋友打开邀请链接即可加入');
      startSending();
    });
    hostPeer.on('connection', (conn) => {
      state.connections.set(conn.peer, conn);
      conn.on('data', (msg) => processHostMessage(conn.peer, msg));
      conn.on('close', () => {
        state.connections.delete(conn.peer);
        releaseSeat(conn.peer);
        removePlayer(conn.peer);
        broadcast({ type: 'leave', id: conn.peer });
      });
      conn.on('error', () => {});
    });
    hostPeer.on('error', (err) => {
      if (!hostOpened && err?.type === 'unavailable-id') {
        try { hostPeer.destroy(); } catch {}
        becomeGuest();
      } else if (!hostOpened) {
        setStatus('创建房间失败，请稍后再试');
      }
    });
  }

  toggle.addEventListener('click', () => root.classList.toggle('open'));
  $('campus-mp-join').addEventListener('click', connect);
  $('campus-mp-leave').addEventListener('click', () => disconnect(true));
  $('campus-mp-passenger').addEventListener('click', togglePassenger);
  $('campus-mp-copy').addEventListener('click', async () => {
    if (!roomInput.value.trim()) roomInput.value = randomRoom();
    state.room = roomInput.value.trim();
    try {
      await navigator.clipboard.writeText(inviteUrl());
      setStatus('邀请链接已复制');
    } catch {
      setStatus(inviteUrl());
    }
  });

  function sendChat() {
    const input = $('campus-mp-chat');
    const text = input.value.trim().slice(0, 120);
    if (!text || !state.connected) return;
    send({ type: 'chat', text });
    addMessage(`${state.nick}：${text}`);
    input.value = '';
  }
  $('campus-mp-send').addEventListener('click', sendChat);
  $('campus-mp-chat').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') sendChat();
    e.stopPropagation();
  });
  for (const input of [nickInput, roomInput]) {
    input.addEventListener('keydown', (e) => e.stopPropagation());
  }

  window.CampusMultiplayer = { connect, disconnect, inviteUrl, state };
  setStatus('尚未连接');
  if (state.room) {
    root.classList.add('open');
    if (state.nick) connect();
  }
})();
