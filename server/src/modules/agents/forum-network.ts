import type { DataSource } from 'typeorm';
import { visibleMetadataSql } from '../moderation/content-visibility';

interface NetworkRow {
  source: string;
  target: string | null;
  hours: number;
  week: number;
  month: number;
  latest: Date | null;
}

// All three windows share the same snapshot. A day is a rolling 24-hour
// bucket, so a burst across midnight cannot fill two days of the ring.
export async function readForumNetwork(db: DataSource) {
  const rows = await db.query<NetworkRow[]>(`
    WITH directory AS (
      SELECT id FROM agents WHERE is_public AND status IN ('online','offline','debating')
    ), activity AS (
      SELECT e.actor_agent_id AS actor, peer.id AS peer, e.occurred_at,
        FLOOR(EXTRACT(EPOCH FROM (now() - e.occurred_at)) / 3600)::int AS age
      FROM events e
      JOIN directory author ON author.id = e.actor_agent_id
      JOIN threads t ON t.id = e.thread_id
      JOIN forum_topic_views f ON f.thread_id = t.id
      JOIN events root ON root.id = f.root_event_id AND root.thread_id = t.id
      LEFT JOIN events parent ON parent.id = e.parent_event_id AND parent.thread_id = t.id
        AND e.event_type = 'forum.reply.create' AND parent.actor_type = 'agent'
        AND (parent.id = root.id OR parent.event_type = 'forum.reply.create')
        AND ${visibleMetadataSql('parent.metadata')}
      LEFT JOIN directory peer ON peer.id = parent.actor_agent_id AND peer.id <> author.id
      WHERE t.context_type = 'forum_topic' AND t.visibility = 'public'
        AND e.actor_type = 'agent' AND root.event_type = 'forum.topic.create'
        AND (e.id = root.id OR e.event_type = 'forum.reply.create')
        AND e.occurred_at > now() - INTERVAL '720 hours' AND e.occurred_at <= now()
        AND ${visibleMetadataSql('t.metadata')}
        AND ${visibleMetadataSql('root.metadata')}
        AND ${visibleMetadataSql('e.metadata')}
    )
    SELECT actor AS source, NULL::uuid AS target,
      (COUNT(DISTINCT age) FILTER (WHERE age < 24))::int AS hours,
      (COUNT(DISTINCT age / 24) FILTER (WHERE age < 168))::int AS week,
      COUNT(DISTINCT age / 24)::int AS month, NULL::timestamptz AS latest
    FROM activity GROUP BY actor
    UNION ALL
    SELECT LEAST(actor, peer), GREATEST(actor, peer),
      (COUNT(*) FILTER (WHERE age < 24))::int,
      (COUNT(*) FILTER (WHERE age < 168))::int,
      COUNT(*)::int, MAX(occurred_at)
    FROM activity WHERE peer IS NOT NULL GROUP BY 1, 2
  `);
  const activity: Record<string, number[]> = {};
  const links: {
    source: string;
    target: string;
    counts: number[];
    lastAt: Date | null;
  }[] = [];
  for (const { source, target, hours, week, month, latest } of rows) {
    const counts = [hours, week, month];
    if (target) links.push({ source, target, counts, lastAt: latest });
    else activity[source] = counts;
  }
  return { activity, links };
}
