"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { createClient, type User } from "@supabase/supabase-js";

export function AquaAuthGate({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!url || !key) {
      setError("Supabaseの認証設定がありません。");
      setLoading(false);
      return;
    }

    const supabase = createClient(url, key);
    let active = true;

    const checkAuth = async () => {
      try {
        const { data, error } = await supabase.auth.getUser();
        if (!active) return;

        setUser(error ? null : data.user);
        setError("");
      } catch {
        if (active) {
          setUser(null);
          setError("認証状態を確認できませんでした。");
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    void checkAuth();

    const { data: { subscription } } =
      supabase.auth.onAuthStateChange((event) => {
        if (event === "SIGNED_OUT") {
          setUser(null);
          setLoading(false);
        } else if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED") {
          void checkAuth();
        }
      });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  if (loading) {
    return (
      <div className="container page-stack">
        <p>ログイン状態を確認しています...</p>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="container page-stack">
        <section className="panel" style={{
          padding: "40px",
          textAlign: "center"
        }}>
          <h1>PROJECT AQUA</h1>
          <h2 style={{ marginTop: "20px" }}>
            ログインが必要です
          </h2>
          <p style={{ margin: "16px 0 24px" }}>
            演習を利用するには、ICS Labにログインしてください。
          </p>

          {error && <p role="alert">{error}</p>}

          <Link className="button button-primary" href="/#ics-login">
            ICS Labでログインする →
          </Link>
        </section>
      </div>
    );
  }

  return <>{children}</>;
}
