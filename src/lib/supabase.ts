import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from './database.types'

const url = import.meta.env.VITE_SUPABASE_URL
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

export const ENV_MISSING = !url || !publishableKey

export type Supabase = SupabaseClient<Database>

export const supabase: Supabase | null = ENV_MISSING
  ? null
  : createClient<Database>(url!, publishableKey!, {
      auth: { persistSession: false },
    })
