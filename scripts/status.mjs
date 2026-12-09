import { loadEnv } from './lib/env.mjs';
import {
  isSupabaseReadEnabled,
  fetchActiveJobsFromSupabase,
  loadSourceWindowsFromSupabase
} from './lib/supabase.mjs';

loadEnv();

if (!isSupabaseReadEnabled()) {
  console.log('Supabase not configured in .env');
  process.exit(1);
}

const [jobs, windows] = await Promise.all([
  fetchActiveJobsFromSupabase(),
  loadSourceWindowsFromSupabase()
]);

console.log(`Live Supabase Active Jobs: ${jobs ? jobs.length : 0}`);
if (windows) {
  for (const [site, info] of Object.entries(windows)) {
    console.log(`- ${site}: last synced ${info.lastRunAt}`);
  }
}
