/**
 * In-memory stand-in for Trystero rooms. Peers in the same room id exchange
 * messages through a shared bus on globalThis, so two freshly imported
 * module instances (two "browsers") can sync deterministically without
 * relays or WebRTC. Deliveries are copied, as a real wire would copy them.
 */

type Receiver = (data: Uint8Array, peerId: string) => void;

interface Member {
  readonly id: string;
  readonly roomId: string;
  readonly receivers: Map<string, Receiver>;
  readonly joinListeners: Array<(peerId: string) => void>;
  readonly leaveListeners: Array<(peerId: string) => void>;
  active: boolean;
}

interface Bus {
  members: Set<Member>;
}

const BUS_KEY = '__loopbackBus';

function bus(): Map<string, Bus> {
  const holder = globalThis as unknown as Record<string, Map<string, Bus>>;
  holder[BUS_KEY] ??= new Map<string, Bus>();
  return holder[BUS_KEY];
}

function roomBus(roomId: string): Bus {
  const rooms = bus();
  let entry = rooms.get(roomId);
  if (!entry) {
    entry = { members: new Set() };
    rooms.set(roomId, entry);
  }
  return entry;
}

let counter = 0;

export function resetLoopback(): void {
  bus().clear();
}

export function joinRoom(_config: unknown, roomId: string, selfId?: string): unknown {
  const member: Member = {
    id: selfId ?? `peer-${(counter += 1)}`,
    roomId,
    receivers: new Map(),
    joinListeners: [],
    leaveListeners: [],
    active: true,
  };
  const room = roomBus(roomId);
  const others = [...room.members];
  room.members.add(member);

  // Listeners are registered synchronously after joinRoom returns; announce afterwards.
  queueMicrotask(() => {
    for (const other of others) {
      if (!other.active) continue;
      other.joinListeners.forEach((listener) => listener(member.id));
      member.joinListeners.forEach((listener) => listener(other.id));
    }
  });

  return {
    makeAction(name: string) {
      const send = (data: Uint8Array, target?: string | string[] | null) => {
        const targets = [...room.members].filter(
          (peer) =>
            peer !== member &&
            peer.active &&
            (target === undefined || target === null
              ? true
              : Array.isArray(target)
                ? target.includes(peer.id)
                : target === peer.id),
        );
        for (const peer of targets) {
          const receiver = peer.receivers.get(name);
          if (!receiver) continue;
          const copy = (
            data instanceof Uint8Array ? new Uint8Array(data) : JSON.parse(JSON.stringify(data))
          ) as Uint8Array;
          queueMicrotask(() => receiver(copy, member.id));
        }
        return Promise.resolve([]);
      };
      const receive = (receiver: Receiver) => {
        member.receivers.set(name, receiver);
      };
      return [send, receive] as const;
    },
    onPeerJoin(listener: (peerId: string) => void) {
      member.joinListeners.push(listener);
    },
    onPeerLeave(listener: (peerId: string) => void) {
      member.leaveListeners.push(listener);
    },
    async leave() {
      member.active = false;
      room.members.delete(member);
      for (const other of room.members) {
        other.leaveListeners.forEach((listener) => listener(member.id));
      }
    },
  };
}
