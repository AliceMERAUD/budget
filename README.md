# Mon Budget

Application de budget personnelle, **privée et chiffrée**, qui s'installe sur ton téléphone.

- Comptes multiples (courant, épargne, espèces…) avec virements internes (non comptés comme dépenses)
- Import de relevés **PDF, CSV ou OFX**, lus directement sur l'appareil
- Catégories personnalisables + règles automatiques qui apprennent de tes choix
- Objectifs d'épargne (avec montant à mettre de côté par mois) et plafonds de dépenses mensuels
- Indicateurs : patrimoine, revenus/dépenses, taux d'épargne, dépenses par catégorie, évolution sur 12 mois

## 🔐 Sécurité

- Tes données ne quittent **jamais** ton appareil : elles sont stockées dans le navigateur, chiffrées en **AES-256-GCM** avec une clé dérivée de ton mot de passe (PBKDF2-SHA256, 310 000 itérations).
- Aucun script externe n'est chargé. Une politique de sécurité (CSP) interdit même à la page de contacter un autre site.
- Le dépôt GitHub ne contient **que le code**, jamais tes données. Il peut donc être public sans risque.
- ⚠️ **Mot de passe oublié = données perdues.** Personne ne peut le réinitialiser. Fais des sauvegardes (Réglages → Exporter une sauvegarde chiffrée).

## 🚀 Mise en ligne sur GitHub Pages (gratuit, ~5 minutes)

1. Crée un compte sur [github.com](https://github.com) si tu n'en as pas.
2. En haut à droite : **+ → New repository**.
   - Nom : `mon-budget`
   - Visibilité : **Public** (GitHub Pages est gratuit pour les dépôts publics ; seul le code est visible, pas tes données)
   - Clique **Create repository**.
3. Sur la page du dépôt, clique **uploading an existing file**.
   Décompresse le zip sur ton ordinateur, puis glisse **tout le contenu du dossier** `mon-budget`
   (les fichiers *et* les dossiers `icons` et `lib`) dans la page. Clique **Commit changes**.
4. Va dans **Settings → Pages**.
   - Source : **Deploy from a branch**
   - Branch : **main** / **(root)** → **Save**
5. Attends 1 à 2 minutes. Ton appli est en ligne à l'adresse :
   `https://TON-PSEUDO.github.io/mon-budget/`

## 📱 Installer sur le téléphone

**iPhone (Safari)** : ouvre l'adresse → bouton **Partager** → **Sur l'écran d'accueil**.
**Android (Chrome)** : ouvre l'adresse → menu **⋮** → **Installer l'application**.

> 💡 Sur iPhone, l'appli installée a son propre stockage, séparé de Safari.
> **Installe-la d'abord, puis crée ton espace depuis l'icône** sur l'écran d'accueil
> (sinon tes données resteraient dans Safari). Une fois installée, elle fonctionne même hors connexion.

## 📥 Importer un relevé

1. Onglet **Importer** → choisis le compte → choisis le fichier.
2. Vérifie les lignes, choisis les catégories (ou « virement vers Livret A », par exemple), puis **Importer**.
3. Tes choix sont retenus : au prochain relevé, les mêmes commerçants seront catégorisés tout seuls.

Les doublons (relevé importé deux fois, ou virement déjà présent depuis l'autre compte) sont détectés et décochés.

**Si ta banque n'est pas bien reconnue** : l'export **CSV ou OFX** (« format Money ») depuis ton espace client est
souvent plus fiable que le PDF. Sinon, en bas de l'écran de vérification, ouvre **Texte extrait (diagnostic)**.
Remplace les montants et les noms par des valeurs fictives et envoie ce texte : le lecteur pourra être adapté à ta banque.

## 🔄 Mettre à jour l'application

Remplace les fichiers dans le dépôt GitHub (Add file → Upload files) et change le numéro dans la première ligne
de `sw.js` (`mon-budget-v1.0.0` → `v1.0.1`). Tes données ne sont pas touchées.

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | Page de l'application (avec la politique de sécurité) |
| `app.js` | Toute la logique : chiffrement, import, catégories, objectifs, graphiques |
| `style.css` | Apparence (mode clair et sombre automatiques) |
| `sw.js` | Fonctionnement hors connexion |
| `manifest.webmanifest`, `icons/` | Installation sur l'écran d'accueil |
| `lib/` | Lecteur PDF [pdf.js](https://mozilla.github.io/pdf.js/) de Mozilla (licence Apache 2.0), hébergé avec l'appli |
