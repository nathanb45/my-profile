# Prospection automatisée — lieu de tournage (Boulogne-Billancourt)

## Architecture

| Rôle | Outil | Quand |
|---|---|---|
| Recherche, vérification et dédoublonnage des prospects, écriture dans le registre | Tâche planifiée Claude ([prompt](prompt-recherche-quotidienne.md)) | Tous les jours à 9 h 06 (Paris) |
| Contrôle anti-doublon final, envoi individuel avec les 5 photos originales, confirmation Gmail, bilan quotidien | Google Apps Script ([Code.gs](apps-script/Code.gs)) dans le compte expéditeur | Toutes les 15 min (agit dès que le lot du jour est `PRET`, limite 14 h) |
| Relevé des réponses, réponses automatiques, rebonds, désinscriptions | Apps Script `syncReponses` | Tous les jours à 17 h |
| Classement des réponses et analyse qualitative | Tâche planifiée Claude ([prompt](prompt-analyse-hebdomadaire.md)) | Dimanche à 18 h 07 |
| Bilan hebdomadaire chiffré et envoi | Apps Script `envoyerBilanHebdo` | Dimanche vers 19 h |

Les photos ne transitent jamais par l'IA : le script les relit dans le message Gmail de référence (`MESSAGE_REFERENCE_ID`), vérifie le nom et la taille exacte de chacune, puis les joint. Si une seule manque, aucun mail n'est envoyé. Cela contourne l'erreur `BLOCKED_FILE_REFERENCE`.

Aucune adresse ni donnée personnelle ne figure dans ce dépôt public : tout est dans le Google Sheet privé créé par `setup()`.

## Garde-fous
- `ACTIF = NON` à l'installation : aucun envoi réel tant que le test n'a pas été validé.
- `MAX_PAR_JOUR` et les quotas sont dans l'onglet `Config` et ne changent que sur décision humaine.
- Dédoublonnage par adresse, domaine (hors gmail.com et autres domaines génériques), entreprise et personne, contre le registre et contre `in:sent` dans Gmail, juste avant chaque envoi.
- Un envoi interrompu (`Envoi en cours`) n'est jamais renvoyé à l'aveugle : le script vérifie dans Gmail.
- Bilan quotidien et bilan hebdomadaire : un seul envoi par période, même si le script se relance.
- Pas de relance, pas de réponse automatique aux prospects, pas de CC ou BCC.

## Installation (une seule fois, environ 10 minutes)
1. Connecté au compte expéditeur, ouvrir https://script.google.com, puis « Nouveau projet ».
2. Remplacer le contenu de `Code.gs` par [apps-script/Code.gs](apps-script/Code.gs).
3. Paramètres du projet : cocher « Afficher le fichier manifeste appsscript.json », puis y coller [apps-script/appsscript.json](apps-script/appsscript.json) (fuseau horaire Europe/Paris).
4. Sélectionner la fonction `setup`, cliquer sur « Exécuter » et accepter les autorisations Gmail, Sheets et déclencheurs. Le journal affiche l'URL du registre.
5. Dans l'onglet `Config` du registre, mettre l'adresse qui reçoit les tests et les bilans dans `EMAIL_BILAN`.
6. Exécuter `testComplet` : un mail de test avec les 5 photos et un bilan de test arrivent sur `EMAIL_BILAN`.
7. Si le test est conforme : `ACTIF = OUI`.
