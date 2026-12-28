export function credentialIssue(env: NodeJS.ProcessEnv) {
  if (!/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ACCOUNT_ID ?? '')) return 'account';
  if (!env.CLOUDFLARE_API_TOKEN?.trim()) return 'credential';
}
