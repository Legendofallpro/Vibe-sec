import type * as NodeHttp from "node:http";

export interface SyntheticTarget {
  readonly server: NodeHttp.Server;
  readonly port: number;
  readonly reset: () => void;
  readonly close: () => Promise<void>;
}

export const SEED_DIGEST: string;
export const createSyntheticTarget: (options?: {
  readonly port?: number;
}) => Promise<SyntheticTarget>;
