import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { Database } from '../../../src/lib/database.types.ts'

// Server-side stand-in for src/lib/supabase.ts: the edge functions create
// their own service-role client, so only the TYPE is shared here. VENDORED
// from src/lib — keep in sync (the client version creates a runtime client;
// this file must stay type-only).
export type Supabase = SupabaseClient<Database>
