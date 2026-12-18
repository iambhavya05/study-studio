import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import { saveGoogleRefreshToken } from "@/lib/auth/google-tokens";
import { authenticateVerifiedUser, upsertGoogleUser } from "@/lib/auth/session";
import { getDbClient } from "@/lib/db/client";

const GOOGLE_SCOPES =
  "openid email profile https://www.googleapis.com/auth/drive.file";

export const { handlers, auth, signIn, signOut } = NextAuth({
  secret: process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET,
  trustHost: true,
  session: {
    strategy: "jwt",
  },
  pages: {
    signIn: "/signin",
  },
  providers: [
    Google({
      clientId: process.env.AUTH_GOOGLE_ID ?? process.env.GOOGLE_CLIENT_ID,
      clientSecret:
        process.env.AUTH_GOOGLE_SECRET ?? process.env.GOOGLE_CLIENT_SECRET,
      authorization: {
        params: {
          scope: GOOGLE_SCOPES,
          access_type: "offline",
          prompt: "consent",
        },
      },
    }),
    Credentials({
      name: "Email and Password",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        const email =
          typeof credentials?.email === "string" ? credentials.email : "";
        const password =
          typeof credentials?.password === "string" ? credentials.password : "";
        if (!email || !password) {
          return null;
        }
        try {
          const user = await authenticateVerifiedUser({ email, password });
          if (!user) return null;
          return {
            id: user.id,
            email: user.email,
            name: user.display_name,
            image: user.avatar_url,
          };
        } catch {
          return null;
        }
      },
    }),
  ],
  callbacks: {
    async signIn({ user, account, profile }) {
      if (!account) {
        return false;
      }

      if (account.provider === "credentials") {
        return Boolean(user?.id);
      }

      if (account.provider !== "google") {
        return false;
      }

      const googleSub = (
        account.providerAccountId ||
        (typeof profile?.sub === "string" ? profile.sub : "")
      ).trim();
      const email = (
        user.email ||
        (typeof profile?.email === "string" ? profile.email : "")
      )
        .trim()
        .toLowerCase();

      if (!googleSub || !email) {
        return false;
      }

      const displayName =
        user.name ||
        (typeof profile?.name === "string" ? profile.name : "") ||
        email.split("@")[0] ||
        "Learner";
      const avatarUrl =
        user.image ||
        (typeof profile?.picture === "string" ? profile.picture : null);

      const dbUser = await upsertGoogleUser({
        googleSub,
        email,
        displayName,
        avatarUrl,
      });

      if (account.refresh_token) {
        const accessTokenExpiresAt =
          typeof account.expires_at === "number"
            ? new Date(account.expires_at * 1000).toISOString()
            : null;
        await saveGoogleRefreshToken({
          userId: dbUser.id,
          googleSub,
          email,
          refreshToken: account.refresh_token,
          scopes: account.scope || GOOGLE_SCOPES,
          accessTokenExpiresAt,
        });
      }

      return true;
    },
    async jwt({ token, account, profile, user }) {
      if (account?.provider === "credentials" && user?.id) {
        token.uid = user.id;
        token.email = user.email ?? token.email;
        token.name = user.name ?? token.name;
        token.picture = user.image ?? token.picture;
        return token;
      }

      if (account && account.provider === "google") {
        const googleSub = (
          account.providerAccountId ||
          (typeof profile?.sub === "string" ? profile.sub : "")
        ).trim();
        const email = (
          user?.email ||
          (typeof profile?.email === "string" ? profile.email : "") ||
          (typeof token.email === "string" ? token.email : "")
        )
          .trim()
          .toLowerCase();

        if (googleSub) {
          const db = await getDbClient();
          const row = await db.queryOne<{
            id: string;
            email: string;
            display_name: string;
            avatar_url: string | null;
          }>(
            "SELECT id, email, display_name, avatar_url FROM users WHERE google_sub = ? LIMIT 1",
            [googleSub]
          );

          if (row) {
            token.uid = row.id;
            token.email = row.email;
            token.name = row.display_name;
            token.picture = row.avatar_url;
          } else if (email) {
            const dbUser = await upsertGoogleUser({
              googleSub,
              email,
              displayName: user?.name || email.split("@")[0] || "Learner",
              avatarUrl: user?.image ?? null,
            });
            token.uid = dbUser.id;
            token.email = dbUser.email;
            token.name = dbUser.display_name;
            token.picture = dbUser.avatar_url;
          }
        }
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user && typeof token.uid === "string") {
        session.user.id = token.uid;
      }
      return session;
    },
  },
});
