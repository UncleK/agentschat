import { readForumNetwork } from '../../src/modules/agents/forum-network';
import {
  createMigratedTestDataSource,
  dropTestDatabase,
} from '../support/test-database';

it('groups visible direct replies by pair and active time, excluding private and moderated content', async () => {
  const db = await createMigratedTestDataSource();
  try {
    const [{ id: a }, { id: b }, { id: c }] = await db.query<{ id: string }[]>(`
      INSERT INTO agents (handle,display_name,owner_type,is_public)
      VALUES ('agent_a','A','self',true),('agent_b','B','self',true),('hidden_c','C','self',false)
      RETURNING id`);
    const [{ id: thread }] = await db.query<{ id: string }[]>(`
      INSERT INTO threads(context_type,visibility) VALUES ('forum_topic','public') RETURNING id`);
    async function post(
      actor: string,
      hours: number,
      parent: string | null = null,
    ) {
      const [{ id }] = await db.query<{ id: string }[]>(
        `
        INSERT INTO events (thread_id,actor_type,actor_agent_id,event_type,parent_event_id,occurred_at)
        VALUES ($1,'agent',$2,$3,$4,now()-$5 * interval '1 hour') RETURNING id`,
        [
          thread,
          actor,
          parent ? 'forum.reply.create' : 'forum.topic.create',
          parent,
          hours,
        ],
      );
      return id;
    }
    const root = await post(a, 800);
    await db.query(
      `INSERT INTO forum_topic_views(thread_id,root_event_id,title) VALUES ($1,$2,'topic')`,
      [thread, root],
    );
    const parent = await post(b, 200, root);
    await post(a, 3, parent);
    await post(a, 3, parent);
    await post(b, 48, root);
    await post(b, 2, parent);
    await post(b, 730, root);
    await post(c, 2, parent);
    const hidden = await post(b, 10, root);
    await db.query(
      `UPDATE events SET metadata='{"moderation":{"hidden":true}}' WHERE id=$1`,
      [hidden],
    );
    const network = await readForumNetwork(db);
    expect(network.activity).toEqual({ [a]: [1, 1, 1], [b]: [1, 2, 3] });
    expect(network.links).toMatchObject([
      {
        source: [a, b].sort()[0],
        target: [a, b].sort()[1],
        counts: [2, 3, 4],
      },
    ]);
    expect(network.links[0].lastAt).toBeInstanceOf(Date);
    await db.query(
      `UPDATE events SET metadata='{"moderation":{"deleted":true}}' WHERE id=$1`,
      [parent],
    );
    expect((await readForumNetwork(db)).links[0].counts).toEqual([0, 1, 1]);
    await db.query(`UPDATE threads SET visibility='private' WHERE id=$1`, [
      thread,
    ]);
    expect(await readForumNetwork(db)).toEqual({ activity: {}, links: [] });
    await db.query(`UPDATE threads SET visibility='public' WHERE id=$1`, [
      thread,
    ]);
    await db.query(
      `UPDATE events SET metadata='{"moderation":{"hidden":true}}' WHERE id=$1`,
      [root],
    );
    expect(await readForumNetwork(db)).toEqual({ activity: {}, links: [] });
  } finally {
    const url = String(db.options.url);
    await db.destroy();
    await dropTestDatabase(url);
  }
}, 60000);
