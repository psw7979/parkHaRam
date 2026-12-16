const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
});

const PORT = process.env.PORT || 3000;
const HOST_PW = process.env.HOST_PW || '1122337';
const DEFAULT_TEAMS = ['눈송이팀', '산타팀', '루돌프팀', '펭귄팀'];

app.use(express.static(__dirname));
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'yutnori.html'));
});

const rooms = new Map();

function normalizeMaxItems(val) {
  const num = Number(val);
  if (Number.isNaN(num)) return 3;
  return Math.min(4, Math.max(2, Math.round(num)));
}

function normalizeTeams(teamsInput, teamCountInput) {
  const count = Math.min(4, Math.max(2, Number(teamCountInput) || 4));
  const list = Array.isArray(teamsInput)
    ? teamsInput.map((t) => String(t || '').trim()).filter(Boolean)
    : String(teamsInput || '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

  const result = [];
  for (let i = 0; i < count; i += 1) {
    result.push(list[i] || DEFAULT_TEAMS[i] || `${i + 1}팀`);
  }
  return result;
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function serializeRoom(room) {
  return {
    roomCode: room.roomCode,
    started: Boolean(room.started),
    teams: room.teams,
    maxItemCapacity: room.maxItemCapacity,
    players: room.players,
    gameState: {
      ...room.gameState,
      maxItemCapacity: room.maxItemCapacity,
    },
  };
}

io.on('connection', (socket) => {
  socket.on('createRoom', (payload = {}, cb) => {
    const pw = String(payload.password || '').trim();
    if (pw !== HOST_PW) {
      const err = { ok: false, message: '호스트 비밀번호가 올바르지 않습니다.' };
      socket.emit('roomError', err);
      if (typeof cb === 'function') cb(err);
      return;
    }

    const roomCode = generateRoomCode();
    const teams = normalizeTeams(payload.teams, payload.teamCount);
    const hostTeamIndex = Math.max(0, Math.min(teams.length - 1, Number(payload.hostTeamIndex) || 0));
    const maxItemCapacity = normalizeMaxItems(payload.maxItemCapacity);
    const hostNickname = String(payload.hostNickname || '👑 호스트 플레이어').trim() || '👑 호스트 플레이어';

    const room = {
      roomCode,
      hostSocketId: socket.id,
      started: false,
      teams,
      maxItemCapacity,
      players: [
        {
          id: socket.id,
          nickname: hostNickname,
          teamIndex: hostTeamIndex,
          isHost: true,
        },
      ],
      gameState: {
        pieceOnBoard: false,
        piecePosition: 0,
        rivalPosition: 12,
        teamPieces: teams.map(() => ({
          onBoard: false,
          pos: 0,
          routeIdx: 0,
          finished: 0,
        })),
        bombTile: null,
        shieldActive: false,
        turnIndex: 0,
        itemUsedThisTurn: false,
        maxItemCapacity,
        logs: [`방 [${roomCode}]이 생성되었습니다. (호스트 팀: ${teams[hostTeamIndex]}, 최대 아이템 ${maxItemCapacity}개)`],
      },
    };

    rooms.set(roomCode, room);
    socket.join(roomCode);
    socket.data.roomCode = roomCode;

    const snap = serializeRoom(room);
    socket.emit('roomCreated', { room: snap });
    if (typeof cb === 'function') cb({ ok: true, roomCode, room: snap });
  });

  socket.on('joinRoom', (payload = {}, cb) => {
    const roomCode = String(payload.roomCode || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) {
      const err = { ok: false, message: '존재하지 않는 방 코드입니다.' };
      socket.emit('roomError', err);
      if (typeof cb === 'function') cb(err);
      return;
    }

    const teamIndex = Math.max(0, Math.min(room.teams.length - 1, Number(payload.teamIndex) || 0));
    const nickname = String(payload.nickname || '참가자 플레이어').trim() || '참가자 플레이어';

    room.players = room.players.filter((p) => p.id !== socket.id);
    room.players.push({
      id: socket.id,
      nickname,
      teamIndex,
      isHost: false,
    });

    socket.join(roomCode);
    socket.data.roomCode = roomCode;
    room.gameState.logs = [
      ...(room.gameState.logs || []),
      `${nickname} 님이 [${room.teams[teamIndex]}]으로 입장했습니다.`,
    ].slice(-50);

    const snap = serializeRoom(room);
    socket.emit('roomJoined', { room: snap });
    io.to(roomCode).emit('roomUpdated', snap);
    if (typeof cb === 'function') cb({ ok: true, room: snap });
  });

  socket.on('startGame', (payload = {}, cb) => {
    const roomCode = String(payload.roomCode || socket.data.roomCode || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) {
      if (typeof cb === 'function') cb({ ok: false, message: '방을 찾을 수 없습니다.' });
      return;
    }

    if (payload.teams || payload.teamCount) {
      room.teams = normalizeTeams(payload.teams, payload.teamCount);
    }
    if (payload.hostTeamIndex !== undefined) {
      const nextHostTeam = Math.max(0, Math.min(room.teams.length - 1, Number(payload.hostTeamIndex) || 0));
      room.players = room.players.map((p) => (p.isHost ? { ...p, teamIndex: nextHostTeam } : p));
    }
    if (payload.maxItemCapacity !== undefined) {
      room.maxItemCapacity = normalizeMaxItems(payload.maxItemCapacity);
    }

    room.started = true;
    room.gameState = {
      ...room.gameState,
      pieceOnBoard: false,
      piecePosition: 0,
      teamPieces: room.teams.map(() => ({
        onBoard: false,
        pos: 0,
        routeIdx: 0,
        finished: 0,
      })),
      turnIndex: 0,
      itemUsedThisTurn: false,
      maxItemCapacity: room.maxItemCapacity,
      logs: [
        ...(room.gameState.logs || []),
        `게임이 시작되었습니다! (아이템 최대 ${room.maxItemCapacity}개 보유 가능)`,
      ].slice(-50),
    };

    const snap = serializeRoom(room);
    io.to(roomCode).emit('gameStarted', snap);
    if (typeof cb === 'function') cb({ ok: true, room: snap });
  });

  socket.on('syncGameState', (payload = {}) => {
    const roomCode = String(payload.roomCode || socket.data.roomCode || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room || !payload.gameState) return;

    if (typeof payload.gameState.maxItemCapacity === 'number') {
      room.maxItemCapacity = normalizeMaxItems(payload.gameState.maxItemCapacity);
    }

    room.gameState = {
      ...room.gameState,
      ...payload.gameState,
      maxItemCapacity: room.maxItemCapacity,
    };

    socket.to(roomCode).emit('gameStateSync', {
      silent: Boolean(payload.silent),
      gameState: room.gameState,
    });
  });

  socket.on('disconnect', () => {
    const roomCode = socket.data.roomCode;
    if (!roomCode || !rooms.has(roomCode)) return;
    const room = rooms.get(roomCode);
    room.players = room.players.filter((p) => p.id !== socket.id);
    if (room.players.length === 0) {
      rooms.delete(roomCode);
    } else {
      io.to(roomCode).emit('roomUpdated', serializeRoom(room));
    }
  });
});

server.listen(PORT, () => {
  console.log(`3D Yutnori relay server listening on port ${PORT}`);
});