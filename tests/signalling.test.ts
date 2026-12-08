import { describe, expect, it } from 'vitest';
import {
  RoomSignaller, generateRoomCode, normaliseRoomCode, roomLink, signallingConfig,
  type ClientMessage, type Handshake, type ServiceMessage, type SignalSocket,
} from '../src/net/signalling';

/** A one-room fake of the planned signalling Worker. */
class FakeService {
  host: FakeSocket | null = null;
  guests = new Map<number, FakeSocket>();
  nextGuest = 1;
  ice = [{ urls: 'turn:turn.example:3478', username: 'u', credential: 'c' }];

  connect = (): SignalSocket => {
    const socket = new FakeSocket(this);
    queueMicrotask(() => socket.onopen?.());
    return socket;
  };

  hostHello: ClientMessage | null = null;

  receive(from: FakeSocket, msg: ClientMessage): void {
    if (msg.t === 'host') {
      this.host = from;
      this.hostHello = msg;
      from.deliver({ t: 'room', code: msg.code ?? 'ABC234', ice: this.ice });
    } else if (msg.t === 'join') {
      if (msg.code !== 'ABC234') { from.deliver({ t: 'error', reason: 'No such room' }); return; }
      const id = this.nextGuest++;
      this.guests.set(id, from);
      from.guestId = id;
      from.deliver({ t: 'joined', guestId: id, ice: this.ice });
      this.host?.deliver({ t: 'guest', guestId: id });
    } else if (msg.t === 'signal') {
      const target = msg.to === 'host' ? this.host : this.guests.get(msg.to);
      target?.deliver({ t: 'signal', from: from.guestId ?? 'host', data: msg.data });
    }
  }
}

class FakeSocket implements SignalSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  guestId?: number;
  constructor(private service: FakeService) {}
  send(text: string): void { this.service.receive(this, JSON.parse(text) as ClientMessage); }
  close(): void { this.onclose?.(); }
  deliver(msg: ServiceMessage): void { queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(msg) })); }
}

function fakeHandshake(log: string[]): Handshake & { ice: RTCIceServer[] } {
  return {
    ice: [],
    async createInvite() { log.push('offer'); return 'SCA1:offer'; },
    async acceptAnswer(answer: string) { log.push(`accept ${answer}`); return 7; },
    async answerInvite(offer: string) { log.push(`answer ${offer}`); return 'SCA1:answer'; },
    setIceServers(servers) { this.ice = servers; },
  };
}

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

describe('room signalling', () => {
  it('stays on the manual link flow until a service URL is configured', () => {
    expect(signallingConfig({})).toBeNull();
    expect(signallingConfig({ VITE_SIGNAL_URL: 'https://not-a-socket' })).toBeNull();
    expect(signallingConfig({ VITE_SIGNAL_URL: 'wss://signal.example/room' })).toEqual({ url: 'wss://signal.example/room' });
  });

  it('makes short, unambiguous room codes and reads them back from links', () => {
    const code = generateRoomCode();
    expect(code).toMatch(/^[A-HJ-KM-NP-Z2-9]{6}$/);
    expect(normaliseRoomCode(roomLink(code, 'https://play.example/'))).toBe(code);
    expect(normaliseRoomCode(' abc-234 ')).toBe('ABC234');
    expect(normaliseRoomCode('ABC1O0')).toBeNull();
    expect(normaliseRoomCode('ABC')).toBeNull();
  });

  it('runs the whole offer/answer handshake through the room, TURN included', async () => {
    const service = new FakeService();
    const hostLog: string[] = [];
    const guestLog: string[] = [];
    const hostShake = fakeHandshake(hostLog);
    const guestShake = fakeHandshake(guestLog);
    let room = '';
    let connected = -1;
    const host = new RoomSignaller({ url: 'wss://x' }, hostShake, {
      onRoom: (c) => { room = c; },
      onGuestConnected: (id) => { connected = id; },
    }, service.connect);
    host.host();
    await flush();
    expect(room).toBe('ABC234');
    expect(hostShake.ice).toEqual(service.ice);

    const guest = new RoomSignaller({ url: 'wss://x' }, guestShake, {}, service.connect);
    guest.join(room.toLowerCase());
    await flush();
    expect(guestShake.ice).toEqual(service.ice);
    expect(hostLog).toEqual(['offer', 'accept SCA1:answer']);
    expect(guestLog).toEqual(['answer SCA1:offer']);
    expect(connected).toBe(7);
  });

  it('asks for a given code and capacity (host migration reclaims the old room)', async () => {
    const service = new FakeService();
    let room = '';
    const host = new RoomSignaller({ url: 'wss://x' }, fakeHandshake([]), { onRoom: (c) => { room = c; } }, service.connect);
    host.host({ code: 'xyz-789', capacity: 11 });
    await flush();
    expect(service.hostHello).toEqual({ t: 'host', code: 'XYZ789', capacity: 11 });
    expect(room).toBe('XYZ789');
    // A bad code is dropped rather than sent.
    host.host({ code: 'nope' });
    await flush();
    expect(service.hostHello).toEqual({ t: 'host' });
  });

  it('reports a bad room instead of hanging', async () => {
    const service = new FakeService();
    const errors: string[] = [];
    const guest = new RoomSignaller({ url: 'wss://x' }, fakeHandshake([]), { onError: (e) => errors.push(e) }, service.connect);
    guest.join('ZZZZZZ');
    await flush();
    expect(errors).toEqual(['No such room']);
    guest.join('nope');
    expect(errors).toEqual(['No such room', 'That is not a room code']);
  });
});
