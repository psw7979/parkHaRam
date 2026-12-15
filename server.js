const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
});

const PORT = process.env.PORT || 3000;
const HOST_PASSWORD = process.env.HOST_PASSWORD || '1122337';

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(__dirname));

function resolveYutnoriHtml() {
  const candidates = [
    path.join(__dirname, 'yutnori.html'),
    path.join(__dirname, 'public', 'yutnori.html'),
    path.join(process.cwd(), 'yutnori.html'),
    path.join(process.cwd(), 'public', 'yutnori.html'),
  ];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      return filePath;
    }
  }
  return null;
}

app.get('/', (req, res) => {
  const htmlPath = resolveYutnoriHtml();
  if (htmlPath) {
    return res.sendFile(htmlPath);
  }
  return res.status(404).type('text/plain').send('yutnori.html 파일을 찾을 수 없습니다.');
});

app.get('/yutnori.html', (req, res) => {
  const htmlPath = resolveYutnoriHtml();
  if (htmlPath) {
    return res.sendFile(htmlPath);
  }
  return res.status(404).type('text/plain').send('yutnori.html 파일을 찾을 수 없습니다.');
});

app.get('/health', (req, res) => {
  res.status(200).json({ ok: true, htmlFound: Boolean(resolveYutnoriHtml()) });
});

const rooms = new Map();

function generateRoomCode(length = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return rooms.has(code) ? generateRoomCode(length) : code;
}

function serializeRoom(room) {
  return {
    roomCode: room.roomCode,
    hostId: room.hostId,
    hostNickname: room.hostNickname,
    teamCount: room.teamCount,
    pieceCount: room.pieceCount,
    maxItems: room.maxItems,
    teams: room.teams,
    players: Array.from(room.players.values()),
    started: room.started,
    gameState: room.gameState,
  };
}

function emitRoomState(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;
  io.to(roomCode).emit('roomUpdated', serializeRoom(room));
}

io.on('connection', (socket) => {
  socket.emit('serverReady', { ok: true, id: socket.id });

  socket.on('createRoom', (payload = {}, ack) => {
    const pw = String(payload.password ?? '').trim();
    if (pw && pw !== HOST_PASSWORD) {
      const err = { ok: false, message: '방장 비밀번호가 올바르지 않습니다.' };
      if (typeof ack === 'function') ack(err);
      socket.emit('roomError', err);
      return;
    }

    const roomCode = generateRoomCode();
    const teamCount = Math.min(4, Math.max(2, Number(payload.teamCount) || 4));
    const pieceCount = Math.min(4, Math.max(2, Number(payload.pieceCount) || 3));
    const maxItems = Math.min(5, Math.max(1, Number(payload.maxItems) || 3));
    const defaultTeams = ['눈송이팀', '산타팀', '루돌프팀', '펭귄팀'].slice(0, teamCount);
    const teams =
      Array.isArray(payload.teams) && payload.teams.length > 0
        ? payload.teams.slice(0, teamCount)
        : defaultTeams;

    const room = {
      roomCode,
      hostId: socket.id,
      hostNickname: String(payload.hostNickname || '👑 방장').trim(),
      teamCount,
      pieceCount,
      maxItems,
      teams,
      players: new Map(),
      started: false,
      gameState: {
        turnIndex: 0,
        lastYut: null,
        piecePosition: 0,
        logs: [`방 [${roomCode}]이 생성되었습니다.`],
      },
    };

    room.players.set(socket.id, {
      id: socket.id,
      nickname: room.hostNickname,
      teamIndex: 0,
      isHost: true,
    });

    rooms.set(roomCode, room);
    socket.join(roomCode);
    socket.data.roomCode = roomCode;

    const result = { ok: true, roomCode, room: serializeRoom(room) };
    socket.emit('roomCreated', result);
    emitRoomState(roomCode);
    if (typeof ack === 'function') ack(result);
  });

  socket.on('joinRoom', (payload = {}, ack) => {
    const roomCode = String(payload.roomCode || '').trim().toUpperCase();
    const room = rooms.get(roomCode);

    if (!room) {
      const err = { ok: false, message: '존재하지 않거나 종료된 방 코드입니다.' };
      if (typeof ack === 'function') ack(err);
      socket.emit('roomError', err);
      return;
    }

    const nickname = String(payload.nickname || '노트북 참가자').trim() || '노트북 참가자';
    const rawTeamIndex = Number(payload.teamIndex);
    const teamIndex =
      Number.isInteger(rawTeamIndex) && rawTeamIndex >= 0 && rawTeamIndex < room.teamCount
        ? rawTeamIndex
        : 0;

    socket.join(roomCode);
    socket.data.roomCode = roomCode;

    room.players.set(socket.id, {
      id: socket.id,
      nickname,
      teamIndex,
      isHost: room.hostId === socket.id,
    });

    room.gameState.logs = [
      ...(room.gameState.logs || []),
      `${nickname}님이 ${room.teams[teamIndex] || `${teamIndex + 1}팀`}으로 참여했습니다.`,
    ].slice(-50);

    const result = { ok: true, roomCode, room: serializeRoom(room) };
    socket.emit('roomJoined', result);
    emitRoomState(roomCode);
    if (typeof ack === 'function') ack(result);
  });

  socket.on('startGame', (payload = {}, ack) => {
    const roomCode = String(payload.roomCode || socket.data.roomCode || '').trim().toUpperCase();
    const room = rooms.get(roomCode);

    if (!room) {
      const err = { ok: false, message: '방을 찾을 수 없습니다.' };
      if (typeof ack === 'function') ack(err);
      socket.emit('roomError', err);
      return;
    }

    if (room.hostId !== socket.id) {
      const err = { ok: false, message: '방장만 게임을 시작할 수 있습니다.' };
      if (typeof ack === 'function') ack(err);
      socket.emit('roomError', err);
      return;
    }

    if (Array.isArray(payload.teams) && payload.teams.length > 0) {
      room.teams = payload.teams;
    }
    if (payload.teamCount) room.teamCount = Number(payload.teamCount);
    if (payload.pieceCount) room.pieceCount = Number(payload.pieceCount);
    if (payload.maxItems) room.maxItems = Number(payload.maxItems);
    if (payload.hostNickname) room.hostNickname = String(payload.hostNickname).trim();

    room.started = true;
    room.gameState = {
      turnIndex: 0,
      lastYut: null,
      piecePosition: 0,
      logs: [...(room.gameState.logs || []), '게임이 시작되었습니다!'].slice(-50),
    };

    const startPayload = serializeRoom(room);
    io.to(roomCode).emit('gameStarted', startPayload);
    emitRoomState(roomCode);
    if (typeof ack === 'function') ack({ ok: true, room: startPayload });
  });

  socket.on('syncGameState', (payload = {}) => {
    const roomCode = String(payload.roomCode || socket.data.roomCode || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) return;

    if (payload.gameState && typeof payload.gameState === 'object') {
      room.gameState = {
        ...room.gameState,
        ...payload.gameState,
        logs: Array.isArray(payload.gameState.logs)
          ? payload.gameState.logs.slice(-50)
          : room.gameState.logs,
      };
    }

    io.to(roomCode).emit('gameStateSync', {
      roomCode,
      silent: Boolean(payload.silent),
      gameState: room.gameState,
      action: payload.action || null,
    });
  });

  socket.on('disconnect', () => {
    const roomCode = socket.data.roomCode;
    if (!roomCode) return;

    const room = rooms.get(roomCode);
    if (!room) return;

    const leaving = room.players.get(socket.id);
    room.players.delete(socket.id);

    if (room.players.size === 0) {
      rooms.delete(roomCode);
      return;
    }

    if (leaving) {
      room.gameState.logs = [
        ...(room.gameState.logs || []),
        `${leaving.nickname}님이 연결을 종료했습니다.`,
      ].slice(-50);
    }

    if (room.hostId === socket.id) {
      const nextHost = room.players.values().next().value;
      if (nextHost) {
        room.hostId = nextHost.id;
        nextHost.isHost = true;
      }
    }

    emitRoomState(roomCode);
  });
});

server.listen(PORT, () => {
  console.log(`Yutnori server running on port ${PORT}`);
});