# Commandes de voyage Discord

Le bot propose deux familles, `/trip` et `/place`, en plus de `/ping`, `/help` et `/status`. Les réponses de voyage sont publiques, en français, avec la couleur Nagi, un ton discret « Aye Sir ! » et un footer attribué à la personne ayant lancé la commande. `/help` décrit aussi chaque sous-commande.

## Commandes

| Commande                                                                    | Comportement                                                                                                                                                              |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/trip list`                                                                | Voyages du serveur courant, dates, statut, nombre de journées et d’étapes ; pagination et liens vers le site.                                                             |
| `/trip show voyage jour`                                                    | Programme d’une journée, horaires, durées de visite, notes et arrêts imbriqués. Jour facultatif : aujourd’hui dans le fuseau du voyage, puis première journée disponible. |
| `/trip today voyage`                                                        | Programme d’aujourd’hui dans le fuseau du voyage. Un message explique l’absence de journée correspondante lorsque le voyage n’a pas lieu aujourd’hui.                     |
| `/trip add voyage lieu [jour]`                                              | Ajoute une occurrence indépendante d’une fiche du catalogue. Sans jour, elle rejoint « À organiser ». Aucun horaire ou durée n’est inventé.                               |
| `/trip remind voyage action [heure] [salon]`                                | Active, désactive ou consulte le programme quotidien automatique. Heure locale du voyage, `09:00` par défaut ; salon courant par défaut. Réservé aux organisateurs.       |
| `/trip vote voyage lieu1 lieu2 [lieu3…lieu5] [question] [duree] [multiple]` | Sondage Discord natif entre deux à cinq lieux publiés distincts, pendant 24 heures par défaut. Durée configurable de 1 à 168 heures ; choix multiples facultatifs.        |
| `/place search recherche`                                                   | Recherche parmi les fiches publiées ; jusqu’à dix résultats, puis menu de consultation. Une fiche unique s’ouvre directement.                                             |
| `/place random [ville] [categorie]`                                         | Une suggestion aléatoire parmi les fiches publiées correspondant aux filtres.                                                                                             |

Les voyages, lieux, villes et catégories se choisissent dans les suggestions Discord. Les journées acceptent également leur numéro affiché, une date `AAAA-MM-JJ` ou `pending` pour « À organiser ». Une recherche de voyage saisie manuellement n’est résolue que si elle est non ambiguë.

Les sondages servent à prendre une décision collective. Ils n’ajoutent pas automatiquement leur résultat au programme ; `/trip add` permet ensuite cet ajout. Les votes et résultats sont gérés par Discord et restent utilisables après un redémarrage du bot.

## Messages et boutons

- Les étapes utilisent le même ordre chronologique que le planificateur web, désormais partagé dans `@nagi/shared`. Les visites sans horaire gardent leur position auprès de leur prochaine voisine planifiée.
- Les arrêts restent rattachés à leur parent. Leurs horaires indicatifs portent `≈` et cessent d’être calculés après une durée inconnue.
- Une prochaine étape est indiquée sur la journée courante. Les boutons permettent de changer de journée, de parcourir les pages d’un programme long et d’ouvrir le site.
- Les boutons et menus restent liés à la personne ayant lancé la commande. Chaque interaction recharge les données et revérifie les accès ; un autre membre reçoit une explication privée sans modifier le message public.
- L’autocomplétion est bornée à 25 choix et à un budget de 1,8 seconde. Une erreur ou une maintenance produit une liste vide, sans second message.
- Les fiches présentent résumé, informations pratiques et liens utiles. Leurs couvertures uploadées sont jointes depuis le stockage privé, sans publier d’URL de stockage. Les photos déjà approuvées en base peuvent aussi être réutilisées avec leurs crédits disponibles ; les exclusions et le mode sans photo sont respectés. Aucun chargement d’image ne lance Serper ou Mapbox.
- Les mentions automatiques sont désactivées. Les textes longs sont limités et les programmes paginés selon les limites Discord.

## Accès et synchronisation

Les commandes de voyage s’utilisent uniquement dans un serveur où Nagi est installé. Le membre doit s’être connecté au moins une fois à Nagi avec son compte Discord. Les voyages sont toujours recherchés dans le serveur de l’interaction, jamais globalement.

Le pont SQL `bot_command` est exécutable uniquement par le backend de confiance. L’identité et les permissions proviennent de l’interaction Discord ; la vérification rafraîchit la seule appartenance courante et conserve les autres espaces du membre. Le contexte JWT temporaire est restauré avant le retour de la RPC.

La publication des fiches et de leur hiérarchie géographique est vérifiée explicitement, y compris lorsque le membre est administrateur global Nagi. Les ajouts réutilisent `mutate_trip_plan`, ses droits de collaboration, son verrou de voyage, ses versions, ses reçus et les événements de synchronisation web. L’identifiant de mutation est stable pour une même interaction Discord ; deux commandes délibérées créent deux occurrences.

La commande de rappel respecte les droits d’organisation existants. Le membre et le bot doivent pouvoir voir et écrire dans le salon choisi ; Nagi doit aussi pouvoir y intégrer des liens. Le sondage exige la permission Discord « Créer des sondages » pour le bot.

Les champs Discord réservés aux commandes globales sont retirés lors d’un enregistrement limité à un serveur. Le chargeur automatique continue à découvrir les modules ; aucun enregistrement manuel par commande n’est nécessaire.

Le routage des interactions utilise le serveur réel `interaction.guildId`. Le champ `commandGuildId` décrit l’enregistrement de la commande et peut manquer dans le payload ; son absence ne doit pas faire ignorer une commande ou son autocomplétion. Une interaction hors du scope configuré reçoit désormais une réponse privée (ou des suggestions vides), plutôt qu’un silence suivi de « The application did not respond ». Les réceptions et refus de scope sont journalisés sans arguments, token ni contenu de message.

## Rappels quotidiens

Les réglages et le suivi des envois sont conservés dans deux tables privées. Le worker du bot vérifie les échéances toutes les 30 secondes. Il ne réclame que les journées datées des voyages planifiés ou en cours, selon le fuseau du voyage et le scope du bot.

Un envoi est réclamé atomiquement une seule fois par voyage et date locale. Avant publication, le worker vérifie à nouveau la présence du créateur dans Discord, son droit d’organisation, la configuration active et les permissions du salon. Le rappel contient le début du programme et un lien vers l’ensemble de la journée.

Le bot doit rester en ligne pour envoyer les rappels. Après une interruption, il accepte un rattrapage de moins de deux heures le même jour local ; les anciens programmes ne sont pas envoyés en rafale. Une réponse réseau incertaine est enregistrée comme telle, sans renvoi automatique susceptible de créer un doublon. Le statut du dernier envoi est consultable avec `/trip remind … action:Consulter`. Aucun membre n’est mentionné automatiquement.

## Configuration et validation

`NEXT_PUBLIC_APP_URL`, déjà présent pour le site, est également validé par le bot afin de construire ses liens. Les autres variables existantes sont réutilisées. L’intent `Guilds` suffit ; aucun nouvel intent privilégié n’est demandé.

La migration `20261130120000_discord_travel_commands.sql` a été appliquée au projet Supabase lié avec le CLI. Une seconde simulation confirme que la base est à jour. Elle ajoute uniquement les tables privées et les fonctions nécessaires aux commandes et rappels.

Validation : **816 tests dans 62 fichiers**, TypeScript du bot, du web et du projet racine, ESLint, build du bot et build Next.js de production. Les scénarios couvrent isolation entre serveurs, droits de collaboration, publication, reprises d’ajout, dates et fuseaux, pagination, composants, sondages, stockage des photos, rappels et interruption d’un envoi. Les régressions de routage construisent également de vraies interactions discord.js à partir de payloads Discord avec ou sans serveur d’enregistrement.

Les interactions et envois Discord sont simulés dans les tests ; aucune commande n’a été exécutée dans un salon réel. Les migrations et contraintes sont exécutées dans PostgreSQL embarqué (PGlite).

Pour charger les nouveaux handlers et synchroniser les commandes :

```sh
pnpm dev:bot
```

Pour un processus de production, reconstruire le bot puis redémarrer le processus qui l’héberge. Une connexion Discord réelle reste nécessaire pour vérifier l’affichage final dans le client et les permissions du salon choisi.

Références : [commandes Discord](https://docs.discord.com/developers/interactions/application-commands), [réponses aux interactions](https://docs.discord.com/developers/interactions/receiving-and-responding), [sondages natifs](https://docs.discord.com/developers/resources/poll).
