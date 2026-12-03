import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Global } from '../../js/src/global';
import { Identifier } from '../../js/src/id/id';
import { parseDuplets } from '../../js/src/lino/duplets';
import { Instance } from '../../js/src/project/instance';
import { createCacheModel } from '../../js/src/provider/cache';
import { Session } from '../../js/src/session';
import { MessageV2 } from '../../js/src/session/message-v2';
import { SessionRevert } from '../../js/src/session/revert';
import { Storage } from '../../js/src/storage/storage';

const legacyRoot = join(Global.Path.data, 'storage');
const linkRoot = join(Global.Path.data, 'api-cache', 'sessions');
const model = { providerID: 'link-assistant', modelID: 'echo' };

const projectID = 'global';
const sessionID = 'ses_legacy';
const oldMessageID = 'msg_000000000001legacy';
const oldPartID = 'prt_000000000001legacy';
const session = {
  id: sessionID,
  projectID,
  directory: process.cwd(),
  title: 'Legacy session',
  version: '0.27.4',
  time: { created: 1, updated: 1 },
};
const legacy = {
  id: oldMessageID,
  sessionID,
  role: 'user',
  time: { created: 1 },
  agent: 'build',
  model,
} as const;

async function legacyFile(key: string[], data: object) {
  await mkdir(join(legacyRoot, ...key.slice(0, -1)), { recursive: true });
  await writeFile(join(legacyRoot, ...key) + '.json', JSON.stringify(data));
}
await legacyFile(['session', projectID, sessionID], session);
await legacyFile(['message', sessionID, oldMessageID], legacy);
await legacyFile(['part', oldMessageID, oldPartID], {
  id: oldPartID,
  sessionID,
  messageID: oldMessageID,
  type: 'text',
  text: 'Old text',
});
await writeFile(join(legacyRoot, 'migration'), '2');

const cacheModel = createCacheModel('fixture', 'graphs');
await cacheModel.doGenerate({
  prompt: [
    { role: 'user', content: [{ type: 'text', text: 'Cache fixture' }] },
  ],
});
const responses = await readdir(
  join(Global.Path.data, 'api-cache', 'fixture', 'graphs')
);
assert.equal(responses.length, 1);
assert.match(responses[0], /\.lino$/);

await Instance.provide({
  directory: process.cwd(),
  async fn() {
    assert.deepEqual(await Session.get(sessionID), session);
    const old = await Session.messages({ sessionID });
    assert.equal(old[0].parts[0].id, oldPartID);
    assert.deepEqual(
      parseDuplets(
        await readFile(
          join(linkRoot, 'message', sessionID, oldMessageID + '.lino'),
          'utf8'
        )
      ).get(oldMessageID),
      ['agent.message', sessionID]
    );

    const other = await Session.create({ title: 'Referenced session' });
    assert.equal(
      await Session.get(other.id).then((value) => value.title),
      'Referenced session'
    );

    const [laterID, earlierID] = [
      Identifier.address('message', sessionID, 'user', 'first'),
      Identifier.address('message', sessionID, 'user', 'second'),
    ].sort();
    await Session.updateMessage({ ...legacy, id: earlierID });
    const assistant = await Session.updateMessage({
      id: laterID,
      parentID: earlierID,
      sessionID,
      role: 'assistant',
      time: { created: 1 },
      mode: 'build',
      path: { cwd: Instance.directory, root: Instance.worktree },
      modelID: model.modelID,
      providerID: model.providerID,
      cost: 0,
      tokens: {
        input: 0,
        output: 0,
        reasoning: 0,
        cache: { read: 0, write: 0 },
      },
    });

    const [laterPartID, earlierPartID] = [
      Identifier.address('part', earlierID, 'input', 'first'),
      Identifier.address('part', earlierID, 'input', 'second'),
    ].sort();
    const part = await Session.updatePart({
      id: earlierPartID,
      sessionID,
      messageID: earlierID,
      type: 'text',
      text: 'first',
      sessionRefs: [other.id],
    });
    const laterPart = await Session.updatePart({
      id: laterPartID,
      sessionID,
      messageID: earlierID,
      type: 'text',
      text: 'second',
    });
    assert.equal(part.type, 'text');
    const changed = {
      ...part,
      text: 'Updated: \n"quotes" \'apostrophe\' `backtick` 🧪 \u0000',
    };
    await Session.updatePart({ part: changed, delta: 'Updated' });

    const messages = await Session.messages({ sessionID });
    assert.deepEqual(
      messages.map(({ info }) => info.id),
      [oldMessageID, earlierID, laterID]
    );
    assert.deepEqual(messages[1].parts, [changed, laterPart]);
    assert.deepEqual(await Session.messages({ sessionID, limit: 1 }), [
      { info: assistant, parts: [] },
    ]);

    const partPath = join(linkRoot, 'part', earlierID, earlierPartID + '.lino');
    const partLinks = parseDuplets(await readFile(partPath, 'utf8'));
    assert.deepEqual(partLinks.get(earlierPartID), ['agent.part', earlierID]);
    assert.deepEqual(partLinks.get(earlierPartID + '.sessionRef.0'), [
      'agent.references-session',
      other.id,
    ]);

    const reverseMessageID = Identifier.address('message', other.id, 'task');
    await Session.updateMessage({
      ...legacy,
      id: reverseMessageID,
      sessionID: other.id,
    });
    const task = await Session.updatePart({
      id: Identifier.address('part', reverseMessageID, 'task'),
      sessionID: other.id,
      messageID: reverseMessageID,
      type: 'tool',
      tool: 'task',
      callID: 'call_task',
      state: {
        status: 'running',
        input: {},
        metadata: { sessionId: sessionID },
        time: { start: 1 },
      },
    });
    assert.deepEqual(task.sessionRefs, [sessionID]);
    assert.deepEqual(await MessageV2.parts(reverseMessageID), [task]);

    const fork = await Session.fork({ sessionID });
    const copied = await Session.messages({ sessionID: fork.id });
    assert.equal(copied[2].info.role, 'assistant');
    assert.equal(copied[2].info.parentID, copied[1].info.id);
    assert.deepEqual(
      copied[1].parts.map(
        ({ id: _id, sessionID: _session, messageID: _message, ...rest }) => rest
      ),
      [
        { type: 'text', text: changed.text, sessionRefs: [other.id] },
        { type: 'text', text: 'second' },
      ]
    );
    const limited = await Session.fork({ sessionID, messageID: laterID });
    assert.equal((await Session.messages({ sessionID: limited.id })).length, 2);

    await SessionRevert.revert({
      sessionID,
      messageID: earlierID,
      partID: laterPartID,
    });
    await SessionRevert.cleanup(await Session.get(sessionID));
    assert.deepEqual(
      (await Session.messages({ sessionID })).map(({ info }) => info.id),
      [oldMessageID, earlierID]
    );
    assert.deepEqual(await MessageV2.parts(earlierID), [changed]);

    await Session.remove(sessionID);
    assert.deepEqual(await Storage.list(['message', sessionID]), []);
    assert.deepEqual(await Storage.list(['part', oldMessageID]), []);
    await assert.rejects(Session.get(sessionID), { name: 'NotFoundError' });
    assert.equal((await Session.get(other.id)).title, 'Referenced session');
  },
});
