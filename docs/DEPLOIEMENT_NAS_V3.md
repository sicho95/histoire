# SichoHistoire 3.1.0 — déploiement NAS
Version candidate indépendante de main/2.4.6. Aucun compte pour les lecteurs ou créateurs.
Les histoires et idées acceptées après relecture automatique sont publiques. L'administrateur
unique (adresse et mot de passe dans le serveur) supervise les quotas, la file, les signalements
et peut retirer les créations. Le PIN Parents est local à chaque appareil ; ce n'est pas une
authentification serveur.

## Portainer (Docker Standalone)
Stacks > Add stack > Git repository. Dépôt : https://github.com/sicho95/histoire.git
Reference : refs/heads/feature/v3.1.0-nas ; compose path : compose.yaml.
Ajouter les variables dans Environment variables (ne jamais les mettre dans Git) :
PUBLIC_ORIGIN=https://histoire.sicho.cc.cd (ou le domaine retenu), ADMIN_EMAIL (adresse choisie),
ADMIN_PASSWORD (unique et >=16 caractères), FREE_ONLY=true, GROQ_API_KEY, CF_ACCOUNT_ID,
CF_API_TOKEN (jeton limité à Workers AI sur le compte concerné), TRUST_CLOUDFLARE=true.
Les autres valeurs sont facultatives, voir .env.example. Déployer. Le volume nommé
histoire_data contient SQLite, médias, ZIP, clés VAPID, checkpoints et compteurs.
Sur QNAP, vérifier que le port hôte 18889 est libre et que l'image linux/amd64 est compatible.
Le conteneur écoute 8080 et n'exécute pas de LLM local.

## Installation alternative (SSH)
git clone --branch feature/v3.1.0-nas https://github.com/sicho95/histoire.git
cd histoire
cp .env.example .env
chmod 600 .env
Renseigner les variables dans .env, puis :
docker compose up -d --build
docker compose logs -f sichohistoire

## Tunnel et sécurité
Dans le tunnel Cloudflare existant, créer le hostname public de PUBLIC_ORIGIN
et le relier à http://ADRESSE_LAN_DU_NAS:18889 (ou à sichohistoire:8080 si le tunnel partage
le réseau Docker). Ne pas rediriger le port 18889 sur Internet. TRUST_CLOUDFLARE=true ne doit
être utilisé que si les requêtes publiques passent exclusivement par Cloudflare.
Utiliser HTTPS pour PWA, microphone, stockage hors ligne et notifications. Accès admin : /admin.html.
Le compte admin est local au serveur (pas Google OAuth). Les sessions admin expirent après 12 h
et après redémarrage. Ne pas partager le mot de passe. Prévoir des règles WAF/limitation de débit
sur le tunnel si le service devient populaire ; le plafond applicatif limite les créations, pas le trafic.
L'application ajoute noindex par défaut, sans empêcher les visites par lien.
Le code Parents reste un garde-fou local non destiné à protéger les quotas ni le serveur.
Les signalements et la relecture IA ne constituent pas une garantie de modération.
Les créations publiques sont destinées à être accompagnées par un adulte : pas de noms réels
complets, coordonnées, école, voix enregistrée ni données personnelles. Le texte des demandes
est transmis aux fournisseurs Groq/Cloudflare/Microsoft pour fabriquer le récit, les images et les MP3.
Le serveur conserve les textes, pas les enregistrements vocaux. L'identifiant de limitation par
connexion est un HMAC d'adresse IP avec sel privé. Les fichiers déjà téléchargés ne peuvent pas
être retirés d'un appareil à distance.

## Zéro frais d'API
Utiliser exclusivement les comptes Groq Free et Cloudflare Workers Free. FREE_ONLY=true est
un engagement de configuration, pas une vérification automatique du contrat. Les quotas du
compte fournisseur sont partagés avec les autres applications éventuelles. Ne pas activer de plan
payant ni de facturation automatique. Les budgets locaux par jour UTC sont conservateurs et
modifiables : 8 créations publiques, 3 par connexion, 12 jobs en file, 160 appels Groq,
150 000 tokens estimés par modèle, 80 appels images, 8 000 neurones réservés, 250 synthèses.
Aucune bascule vers une API payante. Après quota, le job attend et reprend.
Groq 120B et 20B, Edge TTS Python 7.4.2 (service distant sans SLA), FLUX.1 Schnell
et FLUX.2 Klein 4B avec couverture de référence redimensionnée. IMAGE_REFERENCES=false
permet d'utiliser uniquement Schnell. La cohérence visuelle et la prononciation ne sont
pas garanties par les services : recette à l'écoute et à l'image indispensable.

## Recette
1. Ouvrir https://DOMAINE/health : version 3.1.0 ; /api/v3/status : generation=true.
2. Ouvrir la PWA en navigation privée : aucune connexion demandée.
3. Créer une histoire de 8 min, fermer Safari ; vérifier la progression dans /admin.html.
4. Redémarrer le conteneur en cours de fabrication : la file doit reprendre.
5. Ouvrir la bibliothèque depuis deux téléphones ; la même création doit apparaître.
6. Télécharger sur un iPhone, activer le mode avion, relire chaque choix, vérifier MP3 et illustrations.
7. Ajouter une autre idée : vérifier la nouvelle révision et les anciennes idées accessibles.
8. Autoriser les notifications dans la PWA installée ; vérifier la notification de fin.
9. Écouter Vivienne/Rémy, notamment "Bonsoir", dialogues, rythme et fins.
10. Vérifier qu'un visiteur ne peut pas accéder à /api/v3/admin/status sans session et signaler
une histoire de test ; retirer cette histoire avec le compte admin.
Les 198 pistes éditoriales d'origine restent en secours. REGENERATE_EDITORIAL=true met
leurs nouvelles voix dans la file de fond au premier démarrage. Elles ne sont pas écrasées sur GitHub.
Les durées réelles min/max sont calculées sur les MP3 ; la durée demandée est une cible
et non une garantie exacte. Le ZIP et l'archive sont publiés seulement après fabrication des
médias requis. La fabrication complète peut durer plusieurs minutes ou attendre le quota du lendemain.

## Sauvegarde et retour arrière
Sauvegarder le volume entier lorsque le conteneur est arrêté (SQLite WAL + médias + packages + VAPID).
Ne pas supprimer le volume lors d'une mise à jour. La branche main et la PWA GitHub Pages 2.4.6
restent intactes jusqu'à validation. Les données de l'ancien domaine ne migrent pas automatiquement :
exporter/importer les ZIP ou sauvegardes JSON via l'espace Parents. Les brouillons importés restent
locaux ; la publication collaborative est réservée aux créations serveur.
