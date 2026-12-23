import type { IdNamespace } from '../types/register';
import { claimHash } from './ids';
import type { RegisterIndex } from './registerIndex';

/** What a book's shards hold claimed. Each shard is taken apart once, so that asking for many claims stays cheap. */
export class Claims {
  private readonly claimed = new Map<string, ReadonlySet<string>>();

  constructor(private readonly index: RegisterIndex) {}

  has(namespace: IdNamespace, id: string): boolean {
    const hash = claimHash(namespace, id);
    const shard = this.index.shardFor(hash);
    if (shard === null) return false;
    const claimed = this.claimed.get(shard.contractId) ?? new Set(shard.shard.claimed);
    this.claimed.set(shard.contractId, claimed);
    return claimed.has(hash);
  }
}
