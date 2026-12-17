export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      bonus_awards: {
        Row: {
          awarded_at: string;
          bonus_id: string;
          id: string;
          is_vote: boolean;
          submission_id: string | null;
          superseded_at: string | null;
          team_id: string;
        };
        ComputedFields: never;
        Insert: {
          awarded_at?: string;
          bonus_id: string;
          id?: string;
          is_vote?: boolean;
          submission_id?: string | null;
          superseded_at?: string | null;
          team_id: string;
        };
        Update: {
          awarded_at?: string;
          bonus_id?: string;
          id?: string;
          is_vote?: boolean;
          submission_id?: string | null;
          superseded_at?: string | null;
          team_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "bonus_awards_bonus_id_fkey";
            columns: ["bonus_id"];
            isOneToOne: false;
            referencedRelation: "bonuses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "bonus_awards_submission_id_fkey";
            columns: ["submission_id"];
            isOneToOne: false;
            referencedRelation: "submissions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "bonus_awards_team_id_fkey";
            columns: ["team_id"];
            isOneToOne: false;
            referencedRelation: "teams";
            referencedColumns: ["id"];
          },
        ];
      };
      bonus_votes: {
        Row: {
          bonus_id: string;
          created_at: string;
          id: string;
          person_id: string;
          submission_id: string;
          voter_name: string;
        };
        ComputedFields: never;
        Insert: {
          bonus_id: string;
          created_at?: string;
          id?: string;
          person_id: string;
          submission_id: string;
          voter_name: string;
        };
        Update: {
          bonus_id?: string;
          created_at?: string;
          id?: string;
          person_id?: string;
          submission_id?: string;
          voter_name?: string;
        };
        Relationships: [
          {
            foreignKeyName: "bonus_votes_bonus_id_fkey";
            columns: ["bonus_id"];
            isOneToOne: false;
            referencedRelation: "bonuses";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "bonus_votes_person_id_fkey";
            columns: ["person_id"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "bonus_votes_submission_id_fkey";
            columns: ["submission_id"];
            isOneToOne: false;
            referencedRelation: "submissions";
            referencedColumns: ["id"];
          },
        ];
      };
      bonuses: {
        Row: {
          active: boolean;
          config: NonNullable<Json>;
          description: string;
          id: string;
          name: string;
          points: number;
          rule_type: string;
          vote_round: number;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          config?: NonNullable<Json>;
          description?: string;
          id?: string;
          name: string;
          points: number;
          rule_type: string;
          vote_round?: number;
        };
        Update: {
          active?: boolean;
          config?: NonNullable<Json>;
          description?: string;
          id?: string;
          name?: string;
          points?: number;
          rule_type?: string;
          vote_round?: number;
        };
        Relationships: [];
      };
      game_state: {
        Row: {
          ended_at: string | null;
          frostbyte_interval_minutes: number;
          game_start: string | null;
          hard_limit_minutes: number;
          id: number;
          max_penalty: number;
          results_exported_at: string | null;
          results_fingerprint: string | null;
          soft_limit_minutes: number;
          start_accuracy: number | null;
          start_lat: number | null;
          start_lng: number | null;
          test_mode: boolean;
          votes_open_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          ended_at?: string | null;
          frostbyte_interval_minutes?: number;
          game_start?: string | null;
          hard_limit_minutes?: number;
          id?: number;
          max_penalty?: number;
          results_exported_at?: string | null;
          results_fingerprint?: string | null;
          soft_limit_minutes?: number;
          start_accuracy?: number | null;
          start_lat?: number | null;
          start_lng?: number | null;
          test_mode?: boolean;
          votes_open_at?: string | null;
        };
        Update: {
          ended_at?: string | null;
          frostbyte_interval_minutes?: number;
          game_start?: string | null;
          hard_limit_minutes?: number;
          id?: number;
          max_penalty?: number;
          results_exported_at?: string | null;
          results_fingerprint?: string | null;
          soft_limit_minutes?: number;
          start_accuracy?: number | null;
          start_lat?: number | null;
          start_lng?: number | null;
          test_mode?: boolean;
          votes_open_at?: string | null;
        };
        Relationships: [];
      };
      host_lockout: {
        Row: {
          failures: number;
          key: string;
          last_failure: string;
          locked_until: string;
        };
        ComputedFields: never;
        Insert: {
          failures?: number;
          key: string;
          last_failure?: string;
          locked_until?: string;
        };
        Update: {
          failures?: number;
          key?: string;
          last_failure?: string;
          locked_until?: string;
        };
        Relationships: [];
      };
      bug_reports: {
        Row: {
          build_id: string | null;
          created_at: string;
          description: string;
          github_issue_number: number | null;
          github_issue_url: string | null;
          github_status: string;
          id: string;
          reporter_name: string | null;
          request_hash: string;
          screen: string;
          status: "new" | "resolved" | "dismissed";
          task_id: string | null;
          team_id: string | null;
          triaged_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          build_id?: string | null;
          created_at?: string;
          description: string;
          github_issue_number?: number | null;
          github_issue_url?: string | null;
          github_status?: string;
          id: string;
          reporter_name?: string | null;
          request_hash: string;
          screen: string;
          status?: "new" | "resolved" | "dismissed";
          task_id?: string | null;
          team_id?: string | null;
          triaged_at?: string | null;
        };
        Update: {
          build_id?: string | null;
          created_at?: string;
          description?: string;
          github_issue_number?: number | null;
          github_issue_url?: string | null;
          github_status?: string;
          id?: string;
          reporter_name?: string | null;
          request_hash?: string;
          screen?: string;
          status?: "new" | "resolved" | "dismissed";
          task_id?: string | null;
          team_id?: string | null;
          triaged_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "bug_reports_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "bug_reports_team_id_fkey";
            columns: ["team_id"];
            isOneToOne: false;
            referencedRelation: "teams";
            referencedColumns: ["id"];
          },
        ];
      };
      categories: {
        Row: {
          display_order: number;
          id: string;
          name: string;
        };
        ComputedFields: never;
        Insert: {
          display_order?: number;
          id?: string;
          name: string;
        };
        Update: {
          display_order?: number;
          id?: string;
          name?: string;
        };
        Relationships: [];
      };
      player_pairs: {
        Row: {
          created_at: string;
          id: string;
          label: string | null;
          person_a: string;
          person_b: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          label?: string | null;
          person_a: string;
          person_b: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          label?: string | null;
          person_a?: string;
          person_b?: string;
        };
        Relationships: [
          {
            foreignKeyName: "player_pairs_person_a_fkey";
            columns: ["person_a"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "player_pairs_person_b_fkey";
            columns: ["person_b"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
        ];
      };
      rate_limit: {
        Row: {
          count: number;
          key: string;
          window_start: string;
        };
        ComputedFields: never;
        Insert: {
          count?: number;
          key: string;
          window_start: string;
        };
        Update: {
          count?: number;
          key?: string;
          window_start?: string;
        };
        Relationships: [];
      };
      media: {
        Row: {
          created_at: string;
          id: string;
          storage_path: string;
          submission_id: string;
          type: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          storage_path: string;
          submission_id: string;
          type: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          storage_path?: string;
          submission_id?: string;
          type?: string;
        };
        Relationships: [
          {
            foreignKeyName: "media_submission_id_fkey";
            columns: ["submission_id"];
            isOneToOne: false;
            referencedRelation: "submissions";
            referencedColumns: ["id"];
          },
        ];
      };
      people: {
        Row: {
          created_at: string;
          id: string;
          name: string;
          name_key: string;
          small_team: boolean;
          team_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          name: string;
          name_key: string;
          small_team?: boolean;
          team_id?: string | null;
        };
        Update: {
          created_at?: string;
          id?: string;
          name?: string;
          name_key?: string;
          small_team?: boolean;
          team_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "people_team_id_fkey";
            columns: ["team_id"];
            isOneToOne: false;
            referencedRelation: "teams";
            referencedColumns: ["id"];
          },
        ];
      };
      submissions: {
        Row: {
          created_at: string;
          id: string;
          lat: number | null;
          lng: number | null;
          person_id: string;
          person_name: string;
          revision: number;
          status: string;
          task_id: string;
          team_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          lat?: number | null;
          lng?: number | null;
          person_id: string;
          person_name: string;
          status?: string;
          task_id: string;
          team_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          lat?: number | null;
          lng?: number | null;
          person_id?: string;
          person_name?: string;
          status?: string;
          task_id?: string;
          team_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "submissions_person_id_fkey";
            columns: ["person_id"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "submissions_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "tasks";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "submissions_team_id_fkey";
            columns: ["team_id"];
            isOneToOne: false;
            referencedRelation: "teams";
            referencedColumns: ["id"];
          },
        ];
      };
      evidence_intents: {
        Row: {
          created_at: string;
          id: string;
          lat: number | null;
          lng: number | null;
          person_id: string;
          task_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id: string;
          lat?: number | null;
          lng?: number | null;
          person_id: string;
          task_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          lat?: number | null;
          lng?: number | null;
          person_id?: string;
          task_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "evidence_intents_person_id_fkey";
            columns: ["person_id"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "evidence_intents_task_id_fkey";
            columns: ["task_id"];
            isOneToOne: false;
            referencedRelation: "tasks";
            referencedColumns: ["id"];
          },
        ];
      };
      narrator_posts: {
        Row: { id: string; tick: number; kind: string; event_key: string | null; body: string; created_at: string; game_start: string | null };
        Insert: { id?: string; tick: number; kind?: string; event_key?: string | null; body: string; created_at?: string; game_start?: string | null };
        Update: { body?: string };
        Relationships: [];
      };
      notification_events: {
        Row: {
          id: number;
          kind: string;
          title: string;
          body: string;
          route: string;
          audience: string;
          person_id: string | null;
          team_id: string | null;
          exclude_person_id: string | null;
          important: boolean;
          sticky: boolean;
          created_at: string;
          expires_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      tasks: {
        Row: {
          category: string;
          created_at: string;
          description: string;
          difficulty: string;
          first_team: boolean;
          id: string;
          is_return: boolean;
          lat: number | null;
          lng: number | null;
          points: number;
          title: string;
          votable: boolean;
        };
        ComputedFields: never;
        Insert: {
          category: string;
          created_at?: string;
          description?: string;
          difficulty: string;
          first_team?: boolean;
          id?: string;
          is_return?: boolean;
          lat?: number | null;
          lng?: number | null;
          points: number;
          title: string;
          votable?: boolean;
        };
        Update: {
          category?: string;
          created_at?: string;
          description?: string;
          difficulty?: string;
          first_team?: boolean;
          id?: string;
          is_return?: boolean;
          lat?: number | null;
          lng?: number | null;
          points?: number;
          title?: string;
          votable?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: "tasks_category_fkey";
            columns: ["category"];
            isOneToOne: false;
            referencedRelation: "categories";
            referencedColumns: ["name"];
          },
        ];
      };
      teams: {
        Row: {
          captain_person_id: string | null;
          color: string;
          created_at: string;
          id: string;
          join_code: string;
          mascot_key: string | null;
          name: string | null;
        };
        ComputedFields: never;
        Insert: {
          captain_person_id?: string | null;
          color: string;
          created_at?: string;
          id?: string;
          join_code: string;
          mascot_key?: string | null;
          name?: string | null;
        };
        Update: {
          captain_person_id?: string | null;
          color?: string;
          created_at?: string;
          id?: string;
          join_code?: string;
          mascot_key?: string | null;
          name?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "teams_captain_person_id_fkey";
            columns: ["captain_person_id"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
        ];
      };
      vote_ballots: {
        Row: {
          person_id: string;
          picks: number;
          submitted_at: string;
        };
        ComputedFields: never;
        Insert: {
          person_id: string;
          picks?: number;
          submitted_at?: string;
        };
        Update: {
          person_id?: string;
          picks?: number;
          submitted_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "vote_ballots_person_id_fkey";
            columns: ["person_id"];
            isOneToOne: true;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
        ];
      };
      vote_decisions: {
        Row: {
          award_id: string | null;
          bonus_id: string;
          closed_at: string;
          round: number;
          votes: number;
        };
        ComputedFields: never;
        Insert: {
          award_id?: string | null;
          bonus_id: string;
          closed_at?: string;
          round: number;
          votes: number;
        };
        Update: {
          award_id?: string | null;
          bonus_id?: string;
          closed_at?: string;
          round?: number;
          votes?: number;
        };
        Relationships: [
          {
            foreignKeyName: "vote_decisions_award_id_fkey";
            columns: ["award_id"];
            isOneToOne: false;
            referencedRelation: "bonus_awards";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "vote_decisions_bonus_id_fkey";
            columns: ["bonus_id"];
            isOneToOne: false;
            referencedRelation: "bonuses";
            referencedColumns: ["id"];
          },
        ];
      };
      captain_offers: {
        Row: {
          cycle: number;
          id: string;
          offered_at: string;
          person_id: string;
          rank: number;
          status: string;
          team_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          cycle: number;
          id?: string;
          offered_at?: string;
          person_id: string;
          rank: number;
          status?: string;
          team_id?: string | null;
        };
        Update: {
          cycle?: number;
          id?: string;
          offered_at?: string;
          person_id?: string;
          rank?: number;
          status?: string;
          team_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "captain_offers_person_id_fkey";
            columns: ["person_id"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "captain_offers_team_id_fkey";
            columns: ["team_id"];
            isOneToOne: false;
            referencedRelation: "teams";
            referencedColumns: ["id"];
          },
        ];
      };
      draft_log: {
        Row: {
          action: string;
          actor: string;
          created_at: string;
          cycle: number;
          person_id: string | null;
          seq: number;
          team_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor: string;
          created_at?: string;
          cycle: number;
          person_id?: string | null;
          seq: number;
          team_id?: string | null;
        };
        Update: {
          action?: string;
          actor?: string;
          created_at?: string;
          cycle?: number;
          person_id?: string | null;
          seq?: number;
          team_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "draft_log_person_id_fkey";
            columns: ["person_id"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "draft_log_team_id_fkey";
            columns: ["team_id"];
            isOneToOne: false;
            referencedRelation: "teams";
            referencedColumns: ["id"];
          },
        ];
      };
      draft_order: {
        Row: {
          cycle: number;
          initial_small_team: boolean;
          ordinal: number;
          team_id: string;
        };
        ComputedFields: never;
        Insert: {
          cycle: number;
          initial_small_team?: boolean;
          ordinal: number;
          team_id: string;
        };
        Update: {
          cycle?: number;
          initial_small_team?: boolean;
          ordinal?: number;
          team_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "draft_order_team_id_fkey";
            columns: ["team_id"];
            isOneToOne: false;
            referencedRelation: "teams";
            referencedColumns: ["id"];
          },
        ];
      };
      draft_pool: {
        Row: {
          cycle: number;
          person_id: string;
          small_team: boolean;
        };
        ComputedFields: never;
        Insert: {
          cycle: number;
          person_id: string;
          small_team: boolean;
        };
        Update: {
          cycle?: number;
          person_id?: string;
          small_team?: boolean;
        };
        Relationships: [
          {
            foreignKeyName: "draft_pool_person_id_fkey";
            columns: ["person_id"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
        ];
      };
      draft_state: {
        Row: {
          created_at: string;
          current_pick_index: number;
          current_team_id: string | null;
          cycle: number;
          phase: string;
          started_at: string | null;
          team_count: number;
          turn_seq: number;
          updated_at: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          current_pick_index?: number;
          current_team_id?: string | null;
          cycle: number;
          phase?: string;
          started_at?: string | null;
          team_count: number;
          turn_seq?: number;
          updated_at?: string;
          version?: number;
        };
        Update: {
          created_at?: string;
          current_pick_index?: number;
          current_team_id?: string | null;
          cycle?: number;
          phase?: string;
          started_at?: string | null;
          team_count?: number;
          turn_seq?: number;
          updated_at?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "draft_state_current_team_id_fkey";
            columns: ["current_team_id"];
            isOneToOne: false;
            referencedRelation: "teams";
            referencedColumns: ["id"];
          },
        ];
      };
      trivia_answer_key: {
        Row: {
          correct_option: string;
          question_id: string;
        };
        ComputedFields: never;
        Insert: {
          correct_option: string;
          question_id: string;
        };
        Update: {
          correct_option?: string;
          question_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "trivia_answer_key_question_id_fkey";
            columns: ["question_id"];
            isOneToOne: false;
            referencedRelation: "trivia_questions";
            referencedColumns: ["id"];
          },
        ];
      };
      trivia_attempts: {
        Row: {
          answers: Json | null;
          cycle: number;
          elapsed_ms: number | null;
          id: string;
          person_id: string;
          rank: number | null;
          score: number | null;
          started_at: string;
          submitted_at: string | null;
        };
        ComputedFields: never;
        Insert: {
          answers?: Json | null;
          cycle: number;
          elapsed_ms?: number | null;
          id?: string;
          person_id: string;
          rank?: number | null;
          score?: number | null;
          started_at?: string;
          submitted_at?: string | null;
        };
        Update: {
          answers?: Json | null;
          cycle?: number;
          elapsed_ms?: number | null;
          id?: string;
          person_id?: string;
          rank?: number | null;
          score?: number | null;
          started_at?: string;
          submitted_at?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "trivia_attempts_person_id_fkey";
            columns: ["person_id"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
        ];
      };
      trivia_questions: {
        Row: {
          active: boolean;
          created_at: string;
          cycle: number;
          id: string;
          options: NonNullable<Json>;
          ordinal: number;
          prompt: string;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          created_at?: string;
          cycle: number;
          id?: string;
          options: NonNullable<Json>;
          ordinal: number;
          prompt: string;
        };
        Update: {
          active?: boolean;
          created_at?: string;
          cycle?: number;
          id?: string;
          options?: NonNullable<Json>;
          ordinal?: number;
          prompt?: string;
        };
        Relationships: [];
      };
      submission_comments: {
        Row: {
          body: string;
          created_at: string;
          id: string;
          person_id: string;
          submission_id: string;
        };
        ComputedFields: never;
        Insert: {
          body: string;
          created_at?: string;
          id?: string;
          person_id: string;
          submission_id: string;
        };
        Update: {
          body?: string;
          created_at?: string;
          id?: string;
          person_id?: string;
          submission_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "submission_comments_person_id_fkey";
            columns: ["person_id"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "submission_comments_submission_id_fkey";
            columns: ["submission_id"];
            isOneToOne: false;
            referencedRelation: "submissions";
            referencedColumns: ["id"];
          },
        ];
      };
      submission_reactions: {
        Row: {
          created_at: string;
          id: string;
          person_id: string;
          submission_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          person_id: string;
          submission_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          person_id?: string;
          submission_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "submission_reactions_person_id_fkey";
            columns: ["person_id"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "submission_reactions_submission_id_fkey";
            columns: ["submission_id"];
            isOneToOne: false;
            referencedRelation: "submissions";
            referencedColumns: ["id"];
          },
        ];
      };
      submission_comment_reactions: {
        Row: {
          comment_id: string;
          created_at: string;
          id: string;
          person_id: string;
        };
        ComputedFields: never;
        Insert: {
          comment_id: string;
          created_at?: string;
          id?: string;
          person_id: string;
        };
        Update: {
          comment_id?: string;
          created_at?: string;
          id?: string;
          person_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "submission_comment_reactions_comment_id_fkey";
            columns: ["comment_id"];
            isOneToOne: false;
            referencedRelation: "submission_comments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "submission_comment_reactions_person_id_fkey";
            columns: ["person_id"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
        ];
      };
      submission_emoji_reactions: {
        Row: {
          created_at: string;
          emoji: string;
          id: string;
          person_id: string;
          submission_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          emoji: string;
          id?: string;
          person_id: string;
          submission_id: string;
        };
        Update: {
          created_at?: string;
          emoji?: string;
          id?: string;
          person_id?: string;
          submission_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "submission_emoji_reactions_person_id_fkey";
            columns: ["person_id"];
            isOneToOne: false;
            referencedRelation: "people";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "submission_emoji_reactions_submission_id_fkey";
            columns: ["submission_id"];
            isOneToOne: false;
            referencedRelation: "submissions";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      refresh_game_notifications: {
        Args: Record<PropertyKey, never>;
        Returns: undefined;
      };
      prepare_evidence: {
        Args: { p_id: string; p_task: string; p_person: string; p_lat: number | null; p_lng: number | null };
        Returns: string;
      };
      join_person: {
        Args: { p_name: string; p_name_key: string };
        Returns: {
          person_id: string;
          name: string;
          team_id: string | null;
          created: boolean;
        }[];
      };
      cast_bonus_vote: {
        Args: { p_bonus: string; p_submission: string; p_person: string };
        Returns: undefined;
      };
      vote_is_open: {
        Args: { p_bonus: string };
        Returns: boolean;
      };
      submit_ballot: {
        Args: { p_person: string; p_picks: Json };
        Returns: Json;
      };
      open_votes: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      close_votes: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      rename_person: {
        Args: { p_id: string; p_name: string; p_name_key: string };
        Returns: undefined;
      };
      reset_game: {
        Args: { p_setup: Json; p_force?: boolean };
        Returns: Json;
      };
      host_clock_reset: {
        Args: { p_wipe: boolean; p_force: boolean };
        Returns: undefined;
      };
      close_vote: {
        Args: { p_bonus: string; p_round: number };
        Returns: Json;
      };
      reopen_vote: {
        Args: { p_bonus: string; p_round: number };
        Returns: undefined;
      };
      record_awards: {
        Args: { items: Json; computed: boolean };
        Returns: number;
      };
      close_trivia: {
        Args: Record<string, never>;
        Returns: Json;
      };
      clear_onboarding_for_team_change: {
        Args: { p_stop_clock?: boolean };
        Returns: Json;
      };
      get_onboarding_state: {
        Args: { p_person?: string };
        Returns: Json;
      };
      get_trivia_questions: {
        Args: { p_person: string };
        Returns: Json;
      };
      get_trivia_progress: {
        Args: Record<string, never>;
        Returns: Json;
      };
      get_trivia_review: {
        Args: { p_person: string };
        Returns: Json;
      };
      get_trivia_scores: {
        Args: Record<string, never>;
        Returns: Json;
      };
      respond_captain_offer: {
        Args: { p_person: string; p_accept: boolean };
        Returns: Json;
      };
      reset_trivia: {
        Args: { p_questions: Json };
        Returns: Json;
      };
      restart_captains: {
        Args: Record<string, never>;
        Returns: Json;
      };
      start_trivia: {
        Args: Record<string, never>;
        Returns: Json;
      };
      start_trivia_attempt: {
        Args: { p_person: string };
        Returns: Json;
      };
      submit_trivia: {
        Args: { p_person: string; p_answers: Json };
        Returns: Json;
      };
      start_draft: {
        Args: Record<string, never>;
        Returns: Json;
      };
      draft_pick: {
        Args: { p_captain: string; p_pick: string; p_turn_seq: number };
        Returns: Json;
      };
      draft_skip: {
        Args: { p_turn_seq: number };
        Returns: Json;
      };
      draft_auto_pick: {
        Args: { p_turn_seq: number };
        Returns: Json;
      };
      export_game_results: {
        Args: Record<string, never>;
        Returns: Json;
      };
      acknowledge_game_results_export: {
        Args: { p_fingerprint: string };
        Returns: Json;
      };
      results_archive: {
        Args: Record<string, never>;
        Returns: Json;
      };
      toggle_submission_like: {
        Args: { p_person: string; p_submission: string };
        Returns: Json;
      };
      add_submission_comment: {
        Args: { p_person: string; p_submission: string; p_body: string };
        Returns: Json;
      };
      delete_submission_comment: {
        Args: { p_person: string; p_comment: string };
        Returns: Json;
      };
      toggle_comment_like: {
        Args: { p_person: string; p_comment: string };
        Returns: Json;
      };
      toggle_submission_emoji_reaction: {
        Args: { p_person: string; p_submission: string; p_emoji: string };
        Returns: Json;
      };
    };
    Enums: {
      bug_report_status: "new" | "resolved" | "dismissed";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
  storage: {
    Tables: {
      bucket_lifecycle_states: {
        Row: {
          bucket_id: string;
          claim_id: string | null;
          claim_until: string | null;
          continuation: Json | null;
          failure_count: number;
          generation: string | null;
          last_completed_at: string | null;
          last_error: Json | null;
          last_result: Json | null;
          last_started_at: string | null;
          last_success_at: string | null;
          next_run_at: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          bucket_id: string;
          claim_id?: string | null;
          claim_until?: string | null;
          continuation?: Json | null;
          failure_count?: number;
          generation?: string | null;
          last_completed_at?: string | null;
          last_error?: Json | null;
          last_result?: Json | null;
          last_started_at?: string | null;
          last_success_at?: string | null;
          next_run_at?: string | null;
          updated_at?: string;
        };
        Update: {
          bucket_id?: string;
          claim_id?: string | null;
          claim_until?: string | null;
          continuation?: Json | null;
          failure_count?: number;
          generation?: string | null;
          last_completed_at?: string | null;
          last_error?: Json | null;
          last_result?: Json | null;
          last_started_at?: string | null;
          last_success_at?: string | null;
          next_run_at?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "bucket_lifecycle_states_bucket_id_fkey";
            columns: ["bucket_id"];
            isOneToOne: true;
            referencedRelation: "buckets";
            referencedColumns: ["id"];
          },
        ];
      };
      buckets: {
        Row: {
          allowed_mime_types: string[] | null;
          avif_autodetection: boolean | null;
          created_at: string | null;
          file_size_limit: number | null;
          id: string;
          lifecycle_configuration: Json | null;
          lifecycle_configuration_generation: string | null;
          name: string;
          owner: string | null;
          owner_id: string | null;
          public: boolean | null;
          type: Database["storage"]["Enums"]["buckettype"];
          updated_at: string | null;
          versioning_status: string;
        };
        ComputedFields: never;
        Insert: {
          allowed_mime_types?: string[] | null;
          avif_autodetection?: boolean | null;
          created_at?: string | null;
          file_size_limit?: number | null;
          id: string;
          lifecycle_configuration?: Json | null;
          lifecycle_configuration_generation?: string | null;
          name: string;
          owner?: string | null;
          owner_id?: string | null;
          public?: boolean | null;
          type?: Database["storage"]["Enums"]["buckettype"];
          updated_at?: string | null;
          versioning_status?: string;
        };
        Update: {
          allowed_mime_types?: string[] | null;
          avif_autodetection?: boolean | null;
          created_at?: string | null;
          file_size_limit?: number | null;
          id?: string;
          lifecycle_configuration?: Json | null;
          lifecycle_configuration_generation?: string | null;
          name?: string;
          owner?: string | null;
          owner_id?: string | null;
          public?: boolean | null;
          type?: Database["storage"]["Enums"]["buckettype"];
          updated_at?: string | null;
          versioning_status?: string;
        };
        Relationships: [];
      };
      buckets_analytics: {
        Row: {
          created_at: string;
          deleted_at: string | null;
          format: string;
          id: string;
          name: string;
          type: Database["storage"]["Enums"]["buckettype"];
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          deleted_at?: string | null;
          format?: string;
          id?: string;
          name: string;
          type?: Database["storage"]["Enums"]["buckettype"];
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          deleted_at?: string | null;
          format?: string;
          id?: string;
          name?: string;
          type?: Database["storage"]["Enums"]["buckettype"];
          updated_at?: string;
        };
        Relationships: [];
      };
      buckets_vectors: {
        Row: {
          created_at: string;
          id: string;
          type: Database["storage"]["Enums"]["buckettype"];
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id: string;
          type?: Database["storage"]["Enums"]["buckettype"];
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          type?: Database["storage"]["Enums"]["buckettype"];
          updated_at?: string;
        };
        Relationships: [];
      };
      iceberg_namespaces: {
        Row: {
          bucket_name: string;
          catalog_id: string;
          created_at: string;
          id: string;
          metadata: NonNullable<Json>;
          name: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          bucket_name: string;
          catalog_id: string;
          created_at?: string;
          id?: string;
          metadata?: NonNullable<Json>;
          name: string;
          updated_at?: string;
        };
        Update: {
          bucket_name?: string;
          catalog_id?: string;
          created_at?: string;
          id?: string;
          metadata?: NonNullable<Json>;
          name?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "iceberg_namespaces_catalog_id_fkey";
            columns: ["catalog_id"];
            isOneToOne: false;
            referencedRelation: "buckets_analytics";
            referencedColumns: ["id"];
          },
        ];
      };
      iceberg_tables: {
        Row: {
          bucket_name: string;
          catalog_id: string;
          created_at: string;
          id: string;
          location: string;
          name: string;
          namespace_id: string;
          remote_table_id: string | null;
          shard_id: string | null;
          shard_key: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          bucket_name: string;
          catalog_id: string;
          created_at?: string;
          id?: string;
          location: string;
          name: string;
          namespace_id: string;
          remote_table_id?: string | null;
          shard_id?: string | null;
          shard_key?: string | null;
          updated_at?: string;
        };
        Update: {
          bucket_name?: string;
          catalog_id?: string;
          created_at?: string;
          id?: string;
          location?: string;
          name?: string;
          namespace_id?: string;
          remote_table_id?: string | null;
          shard_id?: string | null;
          shard_key?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "iceberg_tables_catalog_id_fkey";
            columns: ["catalog_id"];
            isOneToOne: false;
            referencedRelation: "buckets_analytics";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "iceberg_tables_namespace_id_fkey";
            columns: ["namespace_id"];
            isOneToOne: false;
            referencedRelation: "iceberg_namespaces";
            referencedColumns: ["id"];
          },
        ];
      };
      lifecycle_abandoned_artifacts: {
        Row: {
          attempted_at: string;
          bucket_id: string;
          key: string;
          name: string;
          version: string | null;
        };
        ComputedFields: never;
        Insert: {
          attempted_at?: string;
          bucket_id: string;
          key: string;
          name: string;
          version?: string | null;
        };
        Update: {
          attempted_at?: string;
          bucket_id?: string;
          key?: string;
          name?: string;
          version?: string | null;
        };
        Relationships: [];
      };
      migrations: {
        Row: {
          executed_at: string | null;
          hash: string;
          id: number;
          name: string;
        };
        ComputedFields: never;
        Insert: {
          executed_at?: string | null;
          hash: string;
          id: number;
          name: string;
        };
        Update: {
          executed_at?: string | null;
          hash?: string;
          id?: number;
          name?: string;
        };
        Relationships: [];
      };
      objects: {
        Row: {
          archived_at: string | null;
          bucket_id: string | null;
          created_at: string | null;
          id: string;
          is_delete_marker: boolean;
          is_versioned: boolean;
          last_accessed_at: string | null;
          metadata: Json | null;
          name: string | null;
          owner: string | null;
          owner_id: string | null;
          path_tokens: string[] | null;
          updated_at: string | null;
          user_metadata: Json | null;
          version: string | null;
        };
        ComputedFields: never;
        Insert: {
          archived_at?: string | null;
          bucket_id?: string | null;
          created_at?: string | null;
          id?: string;
          is_delete_marker?: boolean;
          is_versioned?: boolean;
          last_accessed_at?: string | null;
          metadata?: Json | null;
          name?: string | null;
          owner?: string | null;
          owner_id?: string | null;
          path_tokens?: never;
          updated_at?: string | null;
          user_metadata?: Json | null;
          version?: string | null;
        };
        Update: {
          archived_at?: string | null;
          bucket_id?: string | null;
          created_at?: string | null;
          id?: string;
          is_delete_marker?: boolean;
          is_versioned?: boolean;
          last_accessed_at?: string | null;
          metadata?: Json | null;
          name?: string | null;
          owner?: string | null;
          owner_id?: string | null;
          path_tokens?: never;
          updated_at?: string | null;
          user_metadata?: Json | null;
          version?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "objects_bucketId_fkey";
            columns: ["bucket_id"];
            isOneToOne: false;
            referencedRelation: "buckets";
            referencedColumns: ["id"];
          },
        ];
      };
      s3_multipart_uploads: {
        Row: {
          bucket_id: string;
          created_at: string;
          id: string;
          in_progress_size: number;
          key: string;
          metadata: Json | null;
          owner_id: string | null;
          upload_signature: string;
          user_metadata: Json | null;
          version: string;
        };
        ComputedFields: never;
        Insert: {
          bucket_id: string;
          created_at?: string;
          id: string;
          in_progress_size?: number;
          key: string;
          metadata?: Json | null;
          owner_id?: string | null;
          upload_signature: string;
          user_metadata?: Json | null;
          version: string;
        };
        Update: {
          bucket_id?: string;
          created_at?: string;
          id?: string;
          in_progress_size?: number;
          key?: string;
          metadata?: Json | null;
          owner_id?: string | null;
          upload_signature?: string;
          user_metadata?: Json | null;
          version?: string;
        };
        Relationships: [
          {
            foreignKeyName: "s3_multipart_uploads_bucket_id_fkey";
            columns: ["bucket_id"];
            isOneToOne: false;
            referencedRelation: "buckets";
            referencedColumns: ["id"];
          },
        ];
      };
      s3_multipart_uploads_parts: {
        Row: {
          bucket_id: string;
          created_at: string;
          etag: string;
          id: string;
          key: string;
          owner_id: string | null;
          part_number: number;
          size: number;
          upload_id: string;
          version: string;
        };
        ComputedFields: never;
        Insert: {
          bucket_id: string;
          created_at?: string;
          etag: string;
          id?: string;
          key: string;
          owner_id?: string | null;
          part_number: number;
          size?: number;
          upload_id: string;
          version: string;
        };
        Update: {
          bucket_id?: string;
          created_at?: string;
          etag?: string;
          id?: string;
          key?: string;
          owner_id?: string | null;
          part_number?: number;
          size?: number;
          upload_id?: string;
          version?: string;
        };
        Relationships: [
          {
            foreignKeyName: "s3_multipart_uploads_parts_bucket_id_fkey";
            columns: ["bucket_id"];
            isOneToOne: false;
            referencedRelation: "buckets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "s3_multipart_uploads_parts_upload_id_fkey";
            columns: ["upload_id"];
            isOneToOne: false;
            referencedRelation: "s3_multipart_uploads";
            referencedColumns: ["id"];
          },
        ];
      };
      vector_indexes: {
        Row: {
          bucket_id: string;
          created_at: string;
          data_type: string;
          dimension: number;
          distance_metric: string;
          id: string;
          metadata_configuration: Json | null;
          name: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          bucket_id: string;
          created_at?: string;
          data_type: string;
          dimension: number;
          distance_metric: string;
          id?: string;
          metadata_configuration?: Json | null;
          name: string;
          updated_at?: string;
        };
        Update: {
          bucket_id?: string;
          created_at?: string;
          data_type?: string;
          dimension?: number;
          distance_metric?: string;
          id?: string;
          metadata_configuration?: Json | null;
          name?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "vector_indexes_bucket_id_fkey";
            columns: ["bucket_id"];
            isOneToOne: false;
            referencedRelation: "buckets_vectors";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      allow_any_operation: { Args: { expected_operations: string[] }; Returns: boolean };
      allow_only_operation: { Args: { expected_operation: string }; Returns: boolean };
      can_insert_object: {
        Args: { bucketid: string; metadata: Json; name: string; owner: string };
        Returns: undefined;
      };
      delete_lifecycle_objects: {
        Args: { object_ids: string[] };
        Returns: {
          id: string;
          is_delete_marker: boolean;
          metadata: Json;
        }[];
      };
      extension: { Args: { name: string }; Returns: string };
      filename: { Args: { name: string }; Returns: string };
      foldername: { Args: { name: string }; Returns: string[] };
      get_common_prefix: {
        Args: { p_delimiter: string; p_key: string; p_prefix: string };
        Returns: string;
      };
      get_size_by_bucket: {
        Args: { delete_markers?: string; noncurrent_versions?: string };
        Returns: {
          bucket_id: string;
          size: number;
        }[];
      };
      list_multipart_uploads_with_delimiter: {
        Args: {
          bucket_id: string;
          delimiter_param: string;
          max_keys?: number;
          next_key_token?: string;
          next_upload_token?: string;
          prefix_param: string;
          raw_prefix_param?: string;
        };
        Returns: {
          created_at: string;
          id: string;
          key: string;
        }[];
      };
      list_objects_with_delimiter: {
        Args: {
          _bucket_id: string;
          delete_markers?: string;
          delimiter_param: string;
          max_keys?: number;
          next_token?: string;
          next_token_archived_at?: string;
          next_token_version?: string;
          noncurrent_versions?: string;
          prefix_param: string;
          sort_order?: string;
          start_after?: string;
        };
        Returns: {
          archived_at: string;
          created_at: string;
          id: string;
          is_delete_marker: boolean;
          is_versioned: boolean;
          last_accessed_at: string;
          metadata: Json;
          name: string;
          updated_at: string;
          version: string;
        }[];
      };
      operation: { Args: Record<PropertyKey, never>; Returns: string };
      reconcile_lifecycle_state: {
        Args: { policy_changed: boolean; target_bucket_id: string };
        Returns: undefined;
      };
      search: {
        Args: {
          bucketname: string;
          delete_markers?: string;
          levels?: number;
          limits?: number;
          noncurrent_versions?: string;
          offsets?: number;
          prefix: string;
          search?: string;
          sortcolumn?: string;
          sortorder?: string;
        };
        Returns: {
          archived_at: string;
          created_at: string;
          id: string;
          is_delete_marker: boolean;
          is_versioned: boolean;
          last_accessed_at: string;
          metadata: Json;
          name: string;
          updated_at: string;
          version: string;
        }[];
      };
      search_by_timestamp: {
        Args: {
          delete_markers?: string;
          noncurrent_versions?: string;
          p_bucket_id: string;
          p_level: number;
          p_limit: number;
          p_prefix: string;
          p_sort_column: string;
          p_sort_column_after: string;
          p_sort_order: string;
          p_start_after: string;
          p_start_after_version?: string;
        };
        Returns: {
          archived_at: string;
          created_at: string;
          id: string;
          is_delete_marker: boolean;
          is_versioned: boolean;
          key: string;
          last_accessed_at: string;
          metadata: Json;
          name: string;
          updated_at: string;
          version: string;
        }[];
      };
      search_v2: {
        Args: {
          bucket_name: string;
          delete_markers?: string;
          levels?: number;
          limits?: number;
          noncurrent_versions?: string;
          prefix: string;
          sort_column?: string;
          sort_column_after?: string;
          sort_order?: string;
          start_after?: string;
          start_after_archived_at?: string;
          start_after_is_continuation?: boolean;
          start_after_version?: string;
        };
        Returns: {
          archived_at: string;
          created_at: string;
          id: string;
          is_delete_marker: boolean;
          is_versioned: boolean;
          key: string;
          last_accessed_at: string;
          metadata: Json;
          name: string;
          updated_at: string;
          version: string;
        }[];
      };
    };
    Enums: {
      buckettype: "STANDARD" | "ANALYTICS" | "VECTOR";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {
      bug_report_status: ["new", "resolved", "dismissed"],
    },
  },
  storage: {
    Enums: {
      buckettype: ["STANDARD", "ANALYTICS", "VECTOR"],
    },
  },
} as const;
