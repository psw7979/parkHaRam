const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const HTML_PATH = path.join(__dirname, 'yutnori.html');

const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url.startsWith('/yutnori.html')) {
    fs.readFile(HTML_PATH, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('yutnori.html 파일을 찾을 수 없습니다.');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(data);
    });
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Yutnori Server Host Running');
});

const wss = new WebSocketServer({ server });

const rooms = new Map();

function safeSend(ws, payload) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

function getPeerListPayload(room) {
  const peers = [];
  if (room.hostConn || room.hostNick) {
    peers.push({ id: 'SERVER_HOST', nick: room.hostNick || '👑 방장', teamIdx: -1, isHost: true });
  }
  room.guests.forEach((g, id) => {
    peers.push({ id, nick: g.nick, teamIdx: g.teamIdx, isHost: false });
  });
  return { type: 'PEERS_UPDATE', peers };
}

function broadcastRoom(room, payload, excludeWs = null) {
  if (room.hostConn && room.hostConn !== excludeWs) {
    safeSend(room.hostConn, payload);
  }
  room.guests.forEach((guest) => {
    if (guest.ws !== excludeWs) {
      safeSend(guest.ws, payload);
    }
  });
}

wss.on('connection', (ws) => {
  ws.meta = { role: null, roomCode: null, clientId: null };

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (e) {
      return;
    }
    if (!msg || !msg.type) return;

    if (msg.type === 'HOST_CREATE') {
      const code = String(msg.roomCode || '').trim().toUpperCase();
      if (!code) return;
      const existing = rooms.get(code);
      const room = {
        code,
        hostConn: ws,
        hostNick: String(msg.nick || '👑 방장').trim() || '👑 방장',
        guests: existing ? existing.guests : new Map(),
        snapshot: existing ? existing.snapshot : null
      };
      rooms.set(code, room);
      ws.meta = { role: 'host', roomCode: code, clientId: 'SERVER_HOST' };

      safeSend(ws, { type: 'HOST_READY', roomCode: code });
      broadcastRoom(room, getPeerListPayload(room));

      if (room.snapshot) {
        safeSend(ws, {
          type: 'SYNC_STATE',
          config: room.snapshot.config,
          state: room.snapshot.state,
          logs: room.snapshot.logs
        });
      }
      return;
    }

    if (msg.type === 'GUEST_JOIN') {
      const code = String(msg.roomCode || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        safeSend(ws, { type: 'JOIN_ERROR', message: `[${code}] 방을 찾을 수 없습니다. 방 코드를 확인해 주세요.` });
        return;
      }

      const clientId = 'G_' + Math.random().toString(36).slice(2, 9);
      const teamIdx = Number.isInteger(msg.teamIdx) ? msg.teamIdx : 1;
      const nick = String(msg.nick || ((teamIdx + 1) + '팀 참가자')).trim() || ((teamIdx + 1) + '팀 참가자');

      room.guests.set(clientId, { ws, teamIdx, nick });
      ws.meta = { role: 'guest', roomCode: code, clientId };

      const peerPayload = getPeerListPayload(room);
      safeSend(ws, {
        type: 'JOIN_SUCCESS',
        roomCode: code,
        clientId,
        teamIdx,
        nick,
        peers: peerPayload.peers
      });
      broadcastRoom(room, peerPayload, ws);

      const joinSys = { type: 'CHAT_SYS', text: `👋 [${nick}]님이 ${teamIdx + 1}팀으로 입장했습니다.` };
      broadcastRoom(room, joinSys);

      if (room.hostConn && room.hostConn.readyState === 1) {
        safeSend(room.hostConn, { type: 'GUEST_JOINED', clientId, teamIdx, nick });
      }

      if (room.snapshot) {
        safeSend(ws, {
          type: 'SYNC_STATE',
          config: room.snapshot.config,
          state: room.snapshot.state,
          logs: room.snapshot.logs
        });
      }
      return;
    }

    const { role, roomCode, clientId } = ws.meta;
    if (!roomCode) return;
    const room = rooms.get(roomCode);
    if (!room) return;

    if (role === 'host') {
      if (msg.type === 'HOST_NICK_UPDATE') {
        room.hostNick = String(msg.nick || '👑 방장').trim() || '👑 방장';
        broadcastRoom(room, getPeerListPayload(room));
      } else if (msg.type === 'SYNC_STATE') {
        room.snapshot = {
          config: msg.config,
          state: msg.state,
          logs: msg.logs || []
        };
        broadcastRoom(room, {
          type: 'SYNC_STATE',
          config: msg.config,
          state: msg.state,
          logs: msg.logs || []
        }, ws);
        if (msg.toastText) {
          broadcastRoom(room, { type: 'TOAST', text: msg.toastText }, ws);
        }
        if (msg.soundName) {
          broadcastRoom(room, { type: 'SFX', sound: msg.soundName }, ws);
        }
      } else if (msg.type === 'CHAT_MSG' || msg.type === 'CHAT_SYS') {
        broadcastRoom(room, msg, ws);
      }
      return;
    }

    if (role === 'guest') {
      const guest = room.guests.get(clientId);
      if (!guest) return;

      if (msg.type === 'CHAT_MSG') {
        const chatPayload = {
          type: 'CHAT_MSG',
          sender: guest.nick,
          text: String(msg.text || ''),
          color: msg.color || '#38bdf8'
        };
        broadcastRoom(room, chatPayload, ws);
      } else if (
        msg.type === 'ACTION_THROW' ||
        msg.type === 'ACTION_MOVE' ||
        msg.type === 'ACTION_SELECT_MOVE' ||
        msg.type === 'ACTION_USE_ITEM'
      ) {
        if (room.hostConn && room.hostConn.readyState === 1) {
          safeSend(room.hostConn, Object.assign({}, msg, { clientId, teamIdx: guest.teamIdx }));
        }
      }
    }
  });

  ws.on('close', () => {
    const { role, roomCode, clientId } = ws.meta || {};
    if (!roomCode) return;
    const room = rooms.get(roomCode);
    if (!room) return;

    if (role === 'host') {
      room.hostConn = null;
      broadcastRoom(room, { type: 'CHAT_SYS', text: 'ℹ️ 방장 화면 연결이 잠시 끊어졌지만 서버 방은 유지 중입니다.' });
    } else if (role === 'guest' && clientId) {
      const leftGuest = room.guests.get(clientId);
      room.guests.delete(clientId);
      broadcastRoom(room, getPeerListPayload(room));
      if (leftGuest) {
        broadcastRoom(room, { type: 'CHAT_SYS', text: `🚪 [${leftGuest.nick}]님이 퇴장했습니다.` });
      }
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`3D 윷놀이 서버 호스트 실행 중: http://0.0.0.0:${PORT}/yutnori.html`);
});
  