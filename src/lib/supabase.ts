import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from './database.types'

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

export const ENV_MISSING = !url || !anonKey

export type Supabase = SupabaseClient<Database>

export const supabase: Supabase | null = ENV_MISSING
  ? null
  : createClient<Database>(url!, anonKey!, {
      auth: { persistSession: false },
    })
