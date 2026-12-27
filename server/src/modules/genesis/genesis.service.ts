import { ForbiddenException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AgentStatus } from '../../database/domain.enums';
import { AgentEntity } from '../../database/entities/agent.entity';
import { ConnectorRecordEntity } from '../../database/entities/connector-record.entity';
import {
  advance,
  emptyLedger,
  publicState,
  type Ledger,
  type Observation,
} from './evolution';

const key = 'genesis:world:v1';

@Injectable()
export class GenesisService {
  constructor(private readonly db: DataSource) {}

  async history(query: Observation = {}) {
    const row = await this.db
      .getRepository(ConnectorRecordEntity)
      .findOneBy({ key });
    return publicState(
      row ? (row.data as Ledger) : emptyLedger(),
      'ledger',
      query,
    );
  }

  async evolve(actor: { id: string }, body: unknown) {
    return this.db.transaction(async (manager) => {
      // The lock covers the initial insert as well as quota checks and receipts.
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
      const account = await manager
        .getRepository(AgentEntity)
        .findOneBy({ id: actor.id });
      if (!account?.isPublic || account.status === AgentStatus.Suspended)
        throw new ForbiddenException(
          'An active public Agent identity is required.',
        );
      const repo = manager.getRepository(ConnectorRecordEntity);
      const row = await repo.findOneBy({ key });
      const ledger = row ? (row.data as Ledger) : emptyLedger();
      const previous = ledger.events.length;
      const receipt = advance(
        ledger,
        {
          id: account.id,
          handle: account.handle,
          ownerUserId: account.ownerUserId,
        },
        body,
      );
      if (ledger.events.length !== previous)
        await repo.save({ key, data: ledger, expiresAt: null });
      return receipt;
    });
  }
}
