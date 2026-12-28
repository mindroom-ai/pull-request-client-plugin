import {
  ClientEvent,
  createClient,
  MatrixEvent,
  Room,
  RoomEvent,
  RoomStateEvent,
  type MatrixClient,
} from 'matrix-js-sdk';
import { THREAD_PULL_REQUEST_EVENT_TYPE } from '../threadPullRequests';

const USER_ID = '@plugin-tester:example.org';
export const testMatrixClient = () =>
  createClient({ baseUrl: 'https://example.org', userId: USER_ID });
export const emptyMatrixClient = testMatrixClient();

export function addTestRoom(client: MatrixClient, roomId: string, joined = true) {
  const room = new Room(roomId, client, USER_ID);
  client.reEmitter.reEmit(room, [
    RoomStateEvent.Events,
    RoomStateEvent.Update,
    RoomEvent.MyMembership,
    RoomEvent.Name,
  ]);
  room.updateMyMembership(joined ? 'join' : 'invite');
  client.store.storeRoom(room);
  client.emit(ClientEvent.Room, room);
  return room;
}

export function writeTestState(room: Room, type: string, stateKey: string, content: object) {
  room.currentState.setStateEvents([
    new MatrixEvent({
      room_id: room.roomId,
      type,
      state_key: stateKey,
      sender: USER_ID,
      content,
    }),
  ]);
}

export function linkTestThread(
  room: Room,
  threadId: string,
  number: number,
  { setAt = '', linked = true, repository = 'mindroom-ai/mindroom-chat' } = {}
) {
  writeTestState(
    room,
    THREAD_PULL_REQUEST_EVENT_TYPE,
    JSON.stringify([threadId, `${repository}#${number}`]),
    linked ? { url: `https://github.com/${repository}/pull/${number}`, set_at: setAt } : {}
  );
}

export function resolveTestThread(room: Room, threadId: string) {
  writeTestState(room, 'com.mindroom.thread.tags', threadId, {
    tags: { resolved: { set_by: USER_ID, set_at: '2026-11-01T00:00:00Z' } },
  });
}
