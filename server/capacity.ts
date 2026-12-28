import { isIP } from 'node:net';

function limit(value: string | undefined, name: string, fallback: number, ceiling: number) {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value) || Number(value) > ceiling)
    throw Error(name + ' must be an integer between 1 and ' + ceiling);
  return Number(value);
}

// Only proxy peers provisioned by the operator may supply a forwarded client IP.
// A hop count alone is unsafe if there are several routes to the application.
export function capacity(env: NodeJS.ProcessEnv) {
  const trusted = env.TRUSTED_PROXY_CIDRS?.trim();
  const proxies = trusted
    ? trusted.split(',').map((item) => {
        const entry = item.trim();
        const [address, bits, ...extra] = entry.split('/');
        const version = isIP(address!);
        if (
          !version ||
          address!.includes('%') ||
          extra.length ||
          (bits !== undefined &&
            (!/^[1-9]\d*$/.test(bits) || Number(bits) > (version === 4 ? 32 : 128)))
        )
          throw Error(
            'TRUSTED_PROXY_CIDRS requires explicit proxy IPs or nonzero network prefixes',
          );
        return entry;
      })
    : undefined;
  return {
    proxies,
    connections: limit(env.PG_POOL_MAX, 'PG_POOL_MAX', 10, 100),
    streams: limit(env.INSIGHTS_STREAM_LIMIT, 'INSIGHTS_STREAM_LIMIT', 512, 10000),
  };
}
