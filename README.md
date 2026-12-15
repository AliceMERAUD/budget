# Mon Budget

Application de budget personnelle, **privée et chiffrée**, qui s'installe sur ton téléphone.

- Comptes multiples (courant, épargne, espèces…) avec virements internes (non comptés comme dépenses)
- Import de relevés **PDF, CSV ou OFX** (plusieurs à la fois), lus directement sur l'appareil
- Virements entre comptes reconnus automatiquement, doublons détectés
- Catégories personnalisables + règles automatiques qui apprennent de tes choix
- Objectifs d'épargne sur un ou plusieurs comptes (avec montant à mettre de côté par mois) et plafonds de dépenses mensuels sur un groupe de catégories et de comptes (ou tout)
- Scénarios comparés sur 5 ans, modifiables mois par mois
- Prévisions sur 5 ans (salaire, dépenses, inflation, événements prévus, scénario prudent)
- Anti-arnaque : abonnements détectés, doubles débits, hausses de prix, petits débits suspects
- Indicateurs : patrimoine, revenus/dépenses, différence revenus − dépenses sur 12 mois, taux d’épargne, dépenses par catégorie, revenus par source (réguliers/ponctuels), évolution sur 12 mois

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

## 📥 Importer des relevés

1. Onglet **Importer** → choisis un ou **plusieurs** relevés d'un coup (PDF, CSV ou OFX).
2. Chaque fichier est rattaché à un compte. Il est reconnu tout seul si tu as renseigné le **n° de compte** dans Réglages → Comptes ; sinon, choisis-le dans la liste.
3. Vérifie les lignes, choisis les catégories, puis **Importer**. Tes choix sont retenus pour les prochains relevés.

### Virements entre tes comptes
- Un virement (ex. « VIR VERS LIVRET A ») marqué « ↔ vers Livret A » **débite le compte courant et crédite le Livret A** : un seul relevé suffit.
- L'appli repère toute seule les virements (même montant, sens opposé, à 3 jours près) : badge « ✨ Virement détecté ».
- Si tu importes aussi le relevé de l'autre compte, la ligne correspondante est reconnue et **n'est pas comptée deux fois**.
- Si l'autre côté avait déjà été enregistré comme simple revenu ou dépense, il est **fusionné** avec le virement.

### Catégoriser après coup
Dans **Mouvements**, le bouton **🏷️ Catégoriser** ouvre une page qui ne montre que les mouvements sans catégorie. Chaque choix fait disparaître la ligne, s'applique aux mouvements similaires et est retenu pour les prochains imports. Les suggestions de tes règles peuvent être appliquées en un geste.

### Doublons
Les mouvements déjà enregistrés (relevé importé deux fois, même fichier sélectionné deux fois, saisie manuelle identique) sont signalés et décochés. À la saisie manuelle, l'appli te prévient aussi si un mouvement identique existe déjà.

**Si ta banque n'est pas bien reconnue** : l'export **CSV ou OFX** (« format Money ») depuis ton espace client est
souvent plus fiable que le PDF. Sinon, en bas de l'écran de vérification, ouvre **Texte extrait (diagnostic)**.
Remplace les montants et les noms par des valeurs fictives et envoie ce texte : le lecteur pourra être adapté à ta banque.

## 📈 Prévisions sur 5 ans

Depuis le tableau de bord (carte « Prévision à 5 ans ») ou l'onglet Objectifs. Tu indiques ton salaire, son augmentation annuelle,
tes dépenses, leur hausse annuelle (inflation), le rendement de ton épargne et tes grosses dépenses ou rentrées prévues
(voiture, prime, travaux…). Les valeurs sont pré-remplies avec la médiane de tes 6 derniers mois.
Le tableau **année par année** permet de fixer le salaire et les dépenses d'une année précise (alternance puis embauche, etc.).
Tu obtiens le patrimoine estimé à 1, 3 et 5 ans, un scénario prudent (pas d'augmentation, dépenses +10 %, rendement divisé par deux),
le graphique mois par mois et la date estimée à laquelle chaque objectif d'épargne sera atteint.

## 🧪 Scénarios (onglet de Objectifs)

Jusqu'à 4 scénarios comparés sur un même graphique (patrimoine à 1, 3 et 5 ans). Chaque scénario a un salaire et des dépenses
mensuels par défaut, puis un tableau **année par année** (ex. alternance en 2027, CDI à partir de 2028 ; vie chez les parents puis
loyer) et enfin un ajustement **mois par mois** pour les changements en cours d'année. Une case vide reprend la valeur du niveau au-dessus
(mois → année → défaut) ; les mois modifiés sont surlignés.
« Dupliquer » permet de partir d'un scénario existant pour tester une variante.

## 🔄 Recalcul des comptes

Réglages → Comptes → **🔄 Recalcul & écarts**. Pour chaque compte :
- **solde calculé** = solde de départ + tous les mouvements enregistrés ;
- **solde saisi** = celui que tu recopies depuis ta banque, avec sa date ;
- **écart** entre les deux à cette date (un relevé non importé, un doublon ou un mauvais solde de départ).

Tu choisis le solde affiché dans l'appli : **🧮 Calculé** ou **🏦 Saisi (banque)** (le solde de la banque, qui évolue ensuite avec
les nouveaux mouvements). « Ajuster le départ » corrige le solde de départ pour que le calcul retombe exactement sur celui de la banque.

## 🔒 Clôturer un compte

Réglages → touche le compte → **🔒 Clôturer ce compte** : choisis la date de fin et, s'il reste de l'argent, le compte vers lequel
le virer (un virement « Clôture … » est créé). À partir de cette date, le compte n'apparaît plus dans les listes, les choix de compte
ni le patrimoine. Ses mouvements sont gardés : les mois passés, les graphiques et le filtre de Mouvements le montrent toujours.
Les comptes clôturés sont rangés dans Réglages → « Comptes clôturés », avec un bouton **Rouvrir**.

## 🛡️ Anti-arnaque

Sur le tableau de bord, l'appli analyse tes mouvements (sur ton appareil uniquement) et signale :

| Alerte | Ce qui la déclenche |
|---|---|
| ⧉ Débité deux fois ? | Même commerçant, même montant (5 € ou plus), à 2 jours d'écart maximum |
| 🆕 Nouveau prélèvement régulier | Un prélèvement récurrent apparu dans les 60 derniers jours |
| 📈 Hausse de prix | Un abonnement qui augmente de plus de 10 % (et d'au moins 1 €) |
| 🔍 Petit débit inconnu | Un débit de 1 € ou moins chez un commerçant jamais vu (test de carte volée) |
| 🏛️ Nouvel organisme qui prélève | Premier prélèvement SEPA d'un organisme inconnu |
| 💸 Virements fréquents à valider | Au moins 3 virements sortants non catégorisés vers le même bénéficiaire en 3 mois, sans montant ni rythme régulier |

« ✓ Normal » fait disparaître l'alerte (pour les virements fréquents, « ✓ Valider » permet aussi de tous les classer d'un coup) ; « Pas moi ? » explique quoi faire (opposition, remboursement d'un prélèvement SEPA, signalement Perceval).
**📋 Mes abonnements** (bouton dans le bloc Anti-arnaque) liste les dépenses chez un même bénéficiaire, au même jour du mois
(à 2 jours près), au moins 2 mois d'affilée, avec un montant égal ou en hausse (les achats fréquents type courses sont exclus), leur coût par mois et par an,
la date du prochain débit et ceux qui semblent arrêtés. Pour chacun : « ✓ Je garde », « ✂️ À résilier » (l'appli calcule l'économie
annuelle) ou « 🚫 Résilié ». Si un abonnement marqué résilié est encore prélevé ensuite, une alerte rouge apparaît.
« 🙅 Pas un abonnement » le retire de la liste et des totaux (récupérable en bas de la page).

## 🔄 Mettre à jour l'application

Remplace les fichiers dans le dépôt GitHub (Add file → Upload files) et change le numéro dans la première ligne
de `sw.js` (`mon-budget-v1.15.0` → `v1.15.1`). Tes données ne sont pas touchées.

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | Page de l'application (avec la politique de sécurité) |
| `app.js` | Toute la logique : chiffrement, import, catégories, objectifs, graphiques |
| `style.css` | Apparence (mode clair et sombre automatiques) |
| `sw.js` | Fonctionnement hors connexion |
| `manifest.webmanifest`, `icons/` | Installation sur l'écran d'accueil |
| `lib/` | Lecteur PDF [pdf.js](https://mozilla.github.io/pdf.js/) de Mozilla (licence Apache 2.0), hébergé avec l'appli |
