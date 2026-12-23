# Yowyob Mobile BFF

Serveur Backend-For-Frontend (BFF) dedie a l'application mobile Android (`mobile/`).
Il centralise l'authentification Bearer, la rotation atomique des jetons KSM (`15 min` access / `14 j` refresh), le stockage Redis des sessions et l'unification des API HRM, Paie, Administration et Invitations.

## Securite

- Les secrets `KSM_CLIENT_ID`, `KSM_API_KEY` et `SESSION_SECRET` ne sortent jamais du serveur.
- L'APK ne recoit que des jetons opaques compacts (< 2048 octets pour `expo-secure-store`), indexes par hash SHA-256 dans Redis.
- Toutes les routes verifient la session Bearer et les permissions metier avant de relayer vers `KSM_BASE_URL`.
- Les en-tetes sensibles (`Authorization`, `X-Client-Id`, `X-Api-Key`) et mots de passe sont redactes des journaux Pino.

## Demarrage local

1. Copier `deploy/exemple.env.mobile-bff` vers `.env` et renseigner `KSM_BASE_URL`, `KSM_CLIENT_ID`, `KSM_API_KEY`, `SESSION_SECRET`.
2. Lancer Redis local (`docker run -d -p 6379:6379 redis:8.6.2-alpine`).
3. Installer et demarrer :

```bash
npm install
npm run dev
```

Sur emulateur Android, configurer l'APK avec `EXPO_PUBLIC_API_BASE_URL=http://10.0.2.2:4000`.

## Deploiement Docker / Traefik

Utiliser [docker-compose.mobile-bff.yml](./deploy/docker-compose.mobile-bff.yml) avec le fichier `.env` serveur renseigne.
