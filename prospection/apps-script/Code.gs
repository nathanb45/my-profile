/**
 * Prospection lieu de tournage — moteur d'envoi Gmail.
 *
 * Ce script tourne dans le compte Google de l'expéditeur. Il :
 *  - récupère les 5 photos originales depuis le message Gmail de référence et vérifie leur taille ;
 *  - envoie un mail individuel à chaque prospect « Prospect vérifié » du lot du jour (préparé par Claude) ;
 *  - refait un dédoublonnage final (registre + messages envoyés Gmail) avant chaque envoi ;
 *  - enregistre l'identifiant Gmail de chaque envoi confirmé ;
 *  - envoie le bilan quotidien (une seule fois par date) et le bilan hebdomadaire (dimanche ~19 h) ;
 *  - relève les réponses, réponses automatiques, rebonds et désinscriptions.
 *
 * Aucune donnée personnelle n'est écrite dans ce fichier : tout est dans le Google Sheet (onglet Config).
 */

const TZ = 'Europe/Paris';
const SHEET_NAME = 'Prospection tournage — registre';
const HISTORY_QUERY = 'in:sent subject:"Lieu de tournage" subject:"immeuble de bureaux"';
const SUBJECT = 'Lieu de tournage – immeuble de bureaux à Boulogne-Billancourt';

const BODY_AFTER_GREETING = [
  '',
  'Je me permets de vous contacter car nous proposons désormais à la location pour des tournages un immeuble de bureaux à Boulogne-Billancourt.',
  '',
  'Le lieu fait environ 2 000 m² répartis sur 5 étages, avec grands open spaces, bureaux, salles de réunion, terrasses, jardin, ascenseur et parking intérieur. Il est possible de louer un seul étage, plusieurs niveaux ou l’ensemble selon les besoins.',
  '',
  'Nous proposons également des tarifs volontairement compétitifs, généralement inférieurs aux prix du marché pour ce type de lieu.',
  '',
  'Je vous joins quelques photos. N’hésitez pas à me répondre si le lieu vous intéresse.',
  '',
  'Bien à vous,',
  'Nathan',
  '',
  'Si vous ne souhaitez plus recevoir de messages de ma part, vous pouvez simplement me le signaler en répondant à ce mail.'
].join('\n');

const EXPECTED_ATTACHMENTS = [
  { name: 'Screenshot 2026-09-29 at 13.01.00.png', size: 359728 },
  { name: 'Screenshot 2026-09-29 at 13.00.46.png', size: 656765 },
  { name: 'Screenshot 2026-09-29 at 13.00.25.png', size: 632257 },
  { name: 'Screenshot 2026-09-29 at 13.00.32.png', size: 666722 },
  { name: 'Screenshot 2026-09-29 at 13.00.40.png', size: 624605 }
];

const CATEGORIES = [
  'Cinéma et séries',
  'Productions publicitaires',
  'Agences de publicité',
  'Régisseurs et repéreurs',
  'Productions télévisuelles',
  'Clips et shootings photo'
];

const GENERIC_DOMAINS = [
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.fr', 'outlook.com', 'outlook.fr', 'live.com', 'live.fr',
  'yahoo.com', 'yahoo.fr', 'icloud.com', 'me.com', 'mac.com', 'orange.fr', 'wanadoo.fr', 'free.fr', 'sfr.fr',
  'laposte.net', 'neuf.fr', 'aol.com', 'protonmail.com', 'proton.me', 'gmx.fr', 'gmx.com', 'bbox.fr', 'msn.com'
];

const POSITIVE_STATUSES = ['Réponse positive', "Demande d'informations", 'Demande de visite', 'Demande de devis', 'Réservation confirmée'];
const HUMAN_STATUSES = POSITIVE_STATUSES.concat(['Réponse négative', 'Désinscrit']);

const TABS = {
  Config: ['Clé', 'Valeur', 'Description'],
  Prospects: ['ID', 'Date lot', 'Entreprise', 'Site internet', 'Domaine', 'Catégorie', 'Civilité', 'Prénom', 'Nom',
    'Fonction', 'Identité vérifiée', 'Email', 'Source email', 'Source activité', 'Date recherche', 'Date envoi',
    'ID message Gmail', 'Statut envoi', 'Statut commercial', 'Date réponse', 'Nature réponse', 'Demande visite',
    'Demande devis', 'Réservation', 'Désinscription', 'Adresse invalide', 'Commentaires'],
  Lots: ['Date', 'Statut recherche', 'Prospects prévus', 'Exclus recherche', 'Raisons exclusions', 'Écarts répartition',
    'Problèmes recherche', 'Statut envoi', 'Envoyés', 'Échecs', 'Bilan envoyé', 'Horodatage'],
  Exclusions: ['Type', 'Valeur', 'Entreprise', 'Raison', 'Date', 'Origine'],
  'Réponses': ['ID message', 'Date', 'De', 'Email prospect', 'ID prospect', 'Entreprise', 'Objet', 'Type', 'Extrait', 'Analysé'],
  'Bilans hebdo': ['Semaine (lundi)', 'Analyse', 'Rédigé le', 'Envoyé']
};

const DEFAULT_CONFIG = [
  ['ACTIF', 'NON', 'OUI pour autoriser les envois réels aux prospects. Passé à OUI uniquement après validation du test.'],
  ['EMAIL_BILAN', '', 'Adresse qui reçoit les tests et les bilans.'],
  ['NOM_EXPEDITEUR', 'Nathan', "Nom affiché de l'expéditeur."],
  ['MESSAGE_REFERENCE_ID', '1a13542c91dd7642', 'Message Gmail contenant les 5 photos originales.'],
  ['MAX_PAR_JOUR', '20', 'Plafond de mails de prospection par jour. Ne change que sur décision humaine.'],
  ['QUOTA Cinéma et séries', '7', ''],
  ['QUOTA Productions publicitaires', '6', ''],
  ['QUOTA Agences de publicité', '3', ''],
  ['QUOTA Régisseurs et repéreurs', '2', ''],
  ['QUOTA Productions télévisuelles', '1', ''],
  ['QUOTA Clips et shootings photo', '1', ''],
  ['HEURE_LIMITE_ENVOI', '14', "Heure (Paris) après laquelle le lot du jour n'est plus envoyé et le bilan part."]
];

/* ======================================================================
 * Installation et test
 * ====================================================================== */

/** À lancer une fois. Crée le registre, importe l'historique Gmail, installe les déclencheurs. */
function setup() {
  const ss = getSpreadsheet_(true);
  Object.keys(TABS).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      sh.appendRow(TABS[name]);
      sh.setFrozenRows(1);
      sh.getRange(1, 1, 1, TABS[name].length).setFontWeight('bold');
    }
  });
  const def = ss.getSheetByName('Sheet1') || ss.getSheetByName('Feuille 1');
  if (def && ss.getSheets().length > 1) ss.deleteSheet(def);

  const cfg = ss.getSheetByName('Config');
  const existing = cfg.getRange(1, 1, cfg.getLastRow(), 1).getValues().map(function (r) { return r[0]; });
  DEFAULT_CONFIG.forEach(function (row) {
    if (existing.indexOf(row[0]) === -1) cfg.appendRow(row);
  });
  if (!getConfig_('EMAIL_BILAN')) setConfig_('EMAIL_BILAN', Session.getEffectiveUser().getEmail());

  const n = syncHistorique();
  getAttachments_(); // échoue explicitement si les 5 originaux ne sont pas retrouvés

  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('processLots').timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger('syncReponses').timeBased().everyDays(1).atHour(17).create();
  ScriptApp.newTrigger('envoyerBilanHebdo').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(19).create();

  Logger.log('Registre : ' + ss.getUrl());
  Logger.log('Adresses historiques importées depuis Gmail : ' + n);
  Logger.log('Pièces jointes originales : OK (5 fichiers, tailles conformes).');
  Logger.log('Étape suivante : lancer testComplet().');
}

/** Envoie un mail de test complet (texte + 5 photos) et un bilan de test à EMAIL_BILAN. N'envoie rien aux prospects. */
function testComplet() {
  const to = getConfig_('EMAIL_BILAN');
  const report = [];
  let ok = true;
  try {
    const msg = sendProspectMail_(to, 'TEST AUTOMATIQUE — ' + SUBJECT, buildBody_(null));
    const check = verifySentMessage_(msg.getId());
    report.push('Envoi du mail avec 5 pièces jointes : RÉUSSI (ID ' + msg.getId() + ')');
    report.push('Vérification après envoi : ' + check);
  } catch (e) {
    ok = false;
    report.push('Envoi du mail avec pièces jointes : ÉCHEC — ' + e);
  }
  GmailApp.sendEmail(to, 'TEST — Bilan prospection automatique',
    report.join('\n') + '\n\nAucun prospect externe contacté.\nACTIF = ' + getConfig_('ACTIF') +
    (ok ? '\n\nSi le mail de test est conforme, passer ACTIF à OUI dans l’onglet Config.' : ''),
    { name: getConfig_('NOM_EXPEDITEUR') || 'Nathan' });
  Logger.log(report.join('\n'));
}

/* ======================================================================
 * Traitement quotidien (déclenché toutes les 15 minutes)
 * ====================================================================== */

function processLots() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    const today = fmt_(new Date(), 'yyyy-MM-dd');
    const hour = Number(fmt_(new Date(), 'H'));
    const limit = Number(getConfig_('HEURE_LIMITE_ENVOI') || 14);
    const lots = readTab_('Lots');
    let lot = lots.rows.find(function (r) { return dayOf_(r['Date']) === today; });

    resolveInFlight_(); // envois interrompus lors d'une exécution précédente

    if (!lot) {
      if (hour >= 13) {
        appendObj_('Lots', { 'Date': today, 'Statut recherche': 'ABSENT', 'Statut envoi': 'AUCUN',
          'Problèmes recherche': "Aucun lot préparé par la recherche à 13 h (tâche planifiée non exécutée ou interrompue).",
          'Horodatage': new Date() });
        lot = readTab_('Lots').rows.find(function (r) { return dayOf_(r['Date']) === today; });
        sendDailyReport_(today, lot);
      }
      return;
    }
    if (lot['Bilan envoyé']) return;

    const ready = lot['Statut recherche'] === 'PRET';
    const active = String(getConfig_('ACTIF')).toUpperCase() === 'OUI';

    if (ready && active && hour < limit) {
      setByKey_('Lots', 'Date', lot.__row, { 'Statut envoi': 'EN_COURS', 'Horodatage': new Date() });
      sendBatch_(today);
    }

    const pending = readTab_('Prospects').rows.filter(function (r) {
      return dayOf_(r['Date lot']) === today && r['Statut envoi'] === 'Prospect vérifié';
    });
    const finished = ready && (pending.length === 0 || !active || hour >= limit);
    const tooLate = !ready && hour >= limit;
    if (finished || tooLate) {
      if (hour >= limit || !active) {
        pending.forEach(function (r) {
          setByRow_('Prospects', r.__row, { 'Statut envoi': active ? 'Non envoyé (délai dépassé)' : 'Non envoyé (envoi désactivé)' });
        });
      }
      const fresh = readTab_('Lots').rows.find(function (r) { return r.__row === lot.__row; });
      sendDailyReport_(today, fresh);
    }
  } finally {
    lock.releaseLock();
  }
}

function sendBatch_(today) {
  const max = Number(getConfig_('MAX_PAR_JOUR') || 20);
  const attachments = getAttachments_();
  const start = Date.now();
  let prospects = readTab_('Prospects');
  let sentToday = prospects.rows.filter(function (r) {
    return r['Statut envoi'] === 'Mail envoyé' && dayOf_(r['Date envoi']) === today;
  }).length;
  const todo = prospects.rows.filter(function (r) {
    return dayOf_(r['Date lot']) === today && r['Statut envoi'] === 'Prospect vérifié';
  });

  for (let i = 0; i < todo.length; i++) {
    if (Date.now() - start > 4.5 * 60 * 1000) break; // la prochaine exécution continuera
    const p = todo[i];
    if (sentToday >= max) {
      setByRow_('Prospects', p.__row, { 'Statut envoi': 'Non envoyé (plafond atteint)' });
      continue;
    }
    const email = normEmail_(p['Email']);
    const dup = duplicateReason_(p, email);
    if (dup) {
      setByRow_('Prospects', p.__row, { 'Statut envoi': 'Exclu (doublon)', 'Commentaires': appendNote_(p['Commentaires'], dup) });
      continue;
    }
    setByRow_('Prospects', p.__row, { 'Statut envoi': 'Envoi en cours', 'Date envoi': new Date() });
    SpreadsheetApp.flush();
    try {
      const msg = sendProspectMail_(email, SUBJECT, buildBody_(p), attachments);
      const check = verifySentMessage_(msg.getId());
      setByRow_('Prospects', p.__row, { 'Statut envoi': 'Mail envoyé', 'ID message Gmail': msg.getId(),
        'Date envoi': new Date(), 'Statut commercial': 'Sans réponse', 'Commentaires': appendNote_(p['Commentaires'], check) });
      registerExclusions_(p, email, 'Prospecté le ' + today);
      sentToday++;
    } catch (e) {
      setByRow_('Prospects', p.__row, { 'Statut envoi': "Échec d'envoi", 'Commentaires': appendNote_(p['Commentaires'], String(e)) });
    }
    SpreadsheetApp.flush();
  }
}

/** Un envoi resté « Envoi en cours » (exécution coupée) n'est jamais renvoyé à l'aveugle : on regarde Gmail. */
function resolveInFlight_() {
  readTab_('Prospects').rows.filter(function (r) { return r['Statut envoi'] === 'Envoi en cours'; }).forEach(function (r) {
    const email = normEmail_(r['Email']);
    const threads = GmailApp.search('in:sent to:' + email + ' subject:"Lieu de tournage"', 0, 5);
    if (threads.length) {
      const m = threads[0].getMessages().filter(function (x) { return x.getTo().toLowerCase().indexOf(email) !== -1; }).pop();
      setByRow_('Prospects', r.__row, { 'Statut envoi': 'Mail envoyé', 'ID message Gmail': m ? m.getId() : '',
        'Statut commercial': 'Sans réponse', 'Commentaires': appendNote_(r['Commentaires'], 'Envoi confirmé a posteriori dans Gmail') });
      registerExclusions_(r, email, 'Prospecté (confirmé a posteriori)');
    } else {
      setByRow_('Prospects', r.__row, { 'Statut envoi': "Échec d'envoi",
        'Commentaires': appendNote_(r['Commentaires'], 'Exécution interrompue, aucun envoi trouvé dans Gmail ; non renvoyé automatiquement') });
    }
  });
}

function duplicateReason_(p, email) {
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return 'Adresse mail invalide';
  const domain = email.split('@')[1];
  const company = normCompany_(p['Entreprise']);
  const ex = readTab_('Exclusions').rows;
  for (let i = 0; i < ex.length; i++) {
    const type = ex[i]['Type'], val = String(ex[i]['Valeur']).toLowerCase().trim();
    if (type === 'adresse' && val === email) return 'Adresse déjà contactée ou exclue (' + ex[i]['Raison'] + ')';
    if (type === 'domaine' && val === domain && GENERIC_DOMAINS.indexOf(domain) === -1) return 'Domaine déjà prospecté : ' + domain;
    if (type === 'entreprise' && company && normCompany_(val) === company) return 'Entreprise déjà prospectée : ' + ex[i]['Valeur'];
  }
  const others = readTab_('Prospects').rows.filter(function (r) {
    return r.__row !== p.__row && ['Mail envoyé', 'Envoi en cours'].indexOf(r['Statut envoi']) !== -1;
  });
  for (let j = 0; j < others.length; j++) {
    const o = others[j], oe = normEmail_(o['Email']), od = oe.split('@')[1];
    if (oe === email) return 'Adresse déjà contactée (registre)';
    if (od === domain && GENERIC_DOMAINS.indexOf(domain) === -1) return 'Domaine déjà contacté (registre)';
    if (company && normCompany_(o['Entreprise']) === company) return 'Entreprise déjà contactée (registre)';
    if (p['Nom'] && o['Nom'] && String(p['Nom']).toLowerCase() === String(o['Nom']).toLowerCase() &&
        String(p['Prénom']).toLowerCase() === String(o['Prénom']).toLowerCase()) return 'Personne déjà contactée (registre)';
  }
  if (GmailApp.search('in:sent to:' + email, 0, 1).length) return 'Adresse présente dans les messages envoyés Gmail';
  if (GENERIC_DOMAINS.indexOf(domain) === -1 && GmailApp.search('in:sent to:' + domain + ' subject:"Lieu de tournage"', 0, 1).length) {
    return 'Domaine présent dans les messages de prospection envoyés';
  }
  return '';
}

function registerExclusions_(p, email, reason) {
  const domain = email.split('@')[1];
  const today = fmt_(new Date(), 'yyyy-MM-dd');
  appendObj_('Exclusions', { 'Type': 'adresse', 'Valeur': email, 'Entreprise': p['Entreprise'], 'Raison': reason, 'Date': today, 'Origine': 'envoi' });
  if (GENERIC_DOMAINS.indexOf(domain) === -1) {
    appendObj_('Exclusions', { 'Type': 'domaine', 'Valeur': domain, 'Entreprise': p['Entreprise'], 'Raison': reason, 'Date': today, 'Origine': 'envoi' });
  }
  if (p['Entreprise']) {
    appendObj_('Exclusions', { 'Type': 'entreprise', 'Valeur': p['Entreprise'], 'Entreprise': p['Entreprise'], 'Raison': reason, 'Date': today, 'Origine': 'envoi' });
  }
}

/* ======================================================================
 * Mail
 * ====================================================================== */

function buildBody_(p) {
  let greeting = 'Bonjour,';
  if (p && String(p['Identité vérifiée']).toUpperCase() === 'OUI' && p['Nom']) {
    const civ = String(p['Civilité']).trim();
    if (civ === 'M.' || civ === 'Monsieur') greeting = 'Bonjour Monsieur ' + p['Nom'] + ',';
    if (civ === 'Mme' || civ === 'Madame') greeting = 'Bonjour Madame ' + p['Nom'] + ',';
  }
  return greeting + '\n' + BODY_AFTER_GREETING;
}

function sendProspectMail_(to, subject, body, attachments) {
  const files = attachments || getAttachments_();
  if (files.length !== 5) throw new Error('Pièces jointes incomplètes : envoi annulé');
  const draft = GmailApp.createDraft(to, subject, body, { attachments: files, name: getConfig_('NOM_EXPEDITEUR') || 'Nathan' });
  return draft.send(); // renvoie le GmailMessage envoyé (confirmation Gmail)
}

function verifySentMessage_(id) {
  const m = GmailApp.getMessageById(id);
  const att = m.getAttachments();
  const sizes = att.map(function (a) { return a.getSize(); }).sort();
  const expected = EXPECTED_ATTACHMENTS.map(function (a) { return a.size; }).sort();
  const okAtt = att.length === 5 && sizes.join(',') === expected.join(',');
  return 'Gmail ID ' + id + ' ; ' + att.length + ' PJ' + (okAtt ? ' conformes' : ' NON CONFORMES (' + sizes.join(',') + ')');
}

function getAttachments_() {
  const id = getConfig_('MESSAGE_REFERENCE_ID');
  const msg = GmailApp.getMessageById(id);
  if (!msg) throw new Error('Message de référence introuvable : ' + id);
  const atts = msg.getAttachments({ includeInlineImages: false });
  const out = [];
  EXPECTED_ATTACHMENTS.forEach(function (exp) {
    const found = atts.find(function (a) {
      return a.getName().replace(/\s+/g, ' ') === exp.name && a.getSize() === exp.size;
    }) || atts.find(function (a) { return a.getSize() === exp.size; });
    if (!found) throw new Error('Pièce jointe originale manquante ou modifiée : ' + exp.name + ' (' + exp.size + ' octets)');
    out.push(found.copyBlob().setName(exp.name));
  });
  return out;
}

/* ======================================================================
 * Historique Gmail
 * ====================================================================== */

/** Parcourt TOUTES les pages de la recherche historique et alimente l'onglet Exclusions. */
function syncHistorique() {
  const me = Session.getEffectiveUser().getEmail().toLowerCase();
  const own = [me, String(getConfig_('EMAIL_BILAN') || '').toLowerCase()];
  const known = {};
  readTab_('Exclusions').rows.forEach(function (r) { known[r['Type'] + '|' + String(r['Valeur']).toLowerCase()] = true; });
  const rows = [];
  let start = 0, added = 0;
  while (true) {
    const threads = GmailApp.search(HISTORY_QUERY, start, 100);
    if (!threads.length) break;
    threads.forEach(function (t) {
      t.getMessages().forEach(function (m) {
        if (m.getFrom().toLowerCase().indexOf(me) === -1) return;
        extractEmails_(m.getTo() + ',' + m.getCc() + ',' + m.getBcc()).forEach(function (e) {
          if (own.indexOf(e) !== -1) return;
          const d = e.split('@')[1];
          const date = fmt_(m.getDate(), 'yyyy-MM-dd');
          if (!known['adresse|' + e]) { known['adresse|' + e] = true; rows.push(['adresse', e, '', 'Historique Gmail', date, 'gmail']); added++; }
          if (GENERIC_DOMAINS.indexOf(d) === -1 && !known['domaine|' + d]) { known['domaine|' + d] = true; rows.push(['domaine', d, '', 'Historique Gmail', date, 'gmail']); }
        });
      });
    });
    start += threads.length;
  }
  if (rows.length) {
    const sh = getSpreadsheet_().getSheetByName('Exclusions');
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, 6).setValues(rows);
  }
  return added;
}

/* ======================================================================
 * Réponses, rebonds, désinscriptions
 * ====================================================================== */

function syncReponses() {
  const me = Session.getEffectiveUser().getEmail().toLowerCase();
  const prospects = readTab_('Prospects').rows.filter(function (r) { return r['ID message Gmail']; });
  const byMsg = {}, byEmail = {};
  prospects.forEach(function (p) { byMsg[String(p['ID message Gmail'])] = p; byEmail[normEmail_(p['Email'])] = p; });
  const seen = {};
  readTab_('Réponses').rows.forEach(function (r) { seen[String(r['ID message'])] = true; });

  const record = function (m, p, type) {
    if (seen[m.getId()]) return;
    seen[m.getId()] = true;
    appendObj_('Réponses', { 'ID message': m.getId(), 'Date': m.getDate(), 'De': m.getFrom(), 'Email prospect': p['Email'],
      'ID prospect': p['ID'], 'Entreprise': p['Entreprise'], 'Objet': m.getSubject(), 'Type': type,
      'Extrait': String(m.getPlainBody()).replace(/\s+/g, ' ').slice(0, 800), 'Analysé': 'NON' });
    const upd = {};
    if (!p['Date réponse']) upd['Date réponse'] = m.getDate();
    if (type === 'Rebond') { upd['Adresse invalide'] = 'Oui'; upd['Statut commercial'] = 'Adresse invalide'; }
    else if (type === 'Automatique' && (!p['Statut commercial'] || p['Statut commercial'] === 'Sans réponse')) upd['Statut commercial'] = 'Réponse automatique';
    else if (type === 'Désinscription') {
      upd['Désinscription'] = 'Oui'; upd['Statut commercial'] = 'Désinscrit';
      appendObj_('Exclusions', { 'Type': 'adresse', 'Valeur': normEmail_(p['Email']), 'Entreprise': p['Entreprise'], 'Raison': 'Désinscription', 'Date': fmt_(new Date(), 'yyyy-MM-dd'), 'Origine': 'réponse' });
    }
    if (Object.keys(upd).length) setByRow_('Prospects', p.__row, upd);
  };

  // 1. Réponses dans les fils de prospection
  GmailApp.search('subject:"Lieu de tournage" newer_than:40d -in:sent -in:drafts', 0, 300).forEach(function (t) {
    const msgs = t.getMessages();
    const p = msgs.map(function (m) { return byMsg[m.getId()]; }).find(Boolean);
    if (!p) return;
    msgs.forEach(function (m) {
      if (m.getFrom().toLowerCase().indexOf(me) !== -1) return;
      record(m, p, classify_(m));
    });
  });

  // 2. Réponses arrivées dans un nouveau fil
  const emails = Object.keys(byEmail);
  for (let i = 0; i < emails.length; i += 25) {
    const q = 'from:(' + emails.slice(i, i + 25).join(' OR ') + ') newer_than:40d -in:sent';
    GmailApp.search(q, 0, 100).forEach(function (t) {
      t.getMessages().forEach(function (m) {
        const from = extractEmails_(m.getFrom())[0];
        if (from && byEmail[from]) record(m, byEmail[from], classify_(m));
      });
    });
  }

  // 3. Rebonds
  GmailApp.search('from:(mailer-daemon OR postmaster) newer_than:40d', 0, 200).forEach(function (t) {
    t.getMessages().forEach(function (m) {
      const body = String(m.getPlainBody()).toLowerCase();
      emails.forEach(function (e) { if (body.indexOf(e) !== -1) record(m, byEmail[e], 'Rebond'); });
    });
  });
}

function classify_(m) {
  const from = m.getFrom().toLowerCase(), subject = m.getSubject().toLowerCase();
  const body = String(m.getPlainBody()).toLowerCase().slice(0, 1500);
  if (/mailer-daemon|postmaster/.test(from) || /undeliver|non remis|delivery status|échec de la remise|returned mail/.test(subject)) return 'Rebond';
  const auto = String(m.getHeader('Auto-Submitted') || '').toLowerCase();
  if ((auto && auto !== 'no') || /réponse automatique|reponse automatique|absence|out of office|automatic reply|auto-reply|autoreply|accusé de réception/.test(subject)) return 'Automatique';
  if (/ne plus recevoir|désinscri|desinscri|plus me contacter|plus nous contacter|retirez|unsubscribe|ne pas me recontacter|stop\b/.test(body)) return 'Désinscription';
  return 'Humain';
}

/* ======================================================================
 * Bilans
 * ====================================================================== */

function sendDailyReport_(today, lot) {
  const subject = 'Bilan prospection tournage — ' + today;
  if (GmailApp.search('in:sent subject:"' + subject + '"', 0, 1).length) {
    setByRow_('Lots', lot.__row, { 'Bilan envoyé': 'déjà envoyé (détecté dans Gmail)' });
    return;
  }
  const max = Number(getConfig_('MAX_PAR_JOUR') || 20);
  const rows = readTab_('Prospects').rows.filter(function (r) { return dayOf_(r['Date lot']) === today; });
  const sent = rows.filter(function (r) { return r['Statut envoi'] === 'Mail envoyé'; });
  const failed = rows.filter(function (r) { return r['Statut envoi'] === "Échec d'envoi"; });
  const excluded = rows.filter(function (r) { return String(r['Statut envoi']).indexOf('Exclu') === 0; });
  const notSent = rows.filter(function (r) { return String(r['Statut envoi']).indexOf('Non envoyé') === 0; });
  setByRow_('Lots', lot.__row, { 'Envoyés': sent.length, 'Échecs': failed.length, 'Statut envoi': 'TERMINE' });

  const problems = [];
  if (String(getConfig_('ACTIF')).toUpperCase() !== 'OUI') problems.push("Envois désactivés (ACTIF ≠ OUI dans l'onglet Config) : aucun mail de prospection n'a été envoyé.");
  if (lot['Problèmes recherche']) problems.push('Recherche : ' + lot['Problèmes recherche']);
  if (lot['Statut recherche'] !== 'PRET') problems.push('Le lot de prospects du jour n\'a pas été marqué PRET par la recherche.');
  failed.forEach(function (r) { problems.push("Échec d'envoi " + r['Email'] + ' : ' + r['Commentaires']); });
  notSent.forEach(function (r) { problems.push(r['Email'] + ' : ' + r['Statut envoi']); });
  try { getAttachments_(); } catch (e) { problems.push(String(e)); }

  const quotas = CATEGORIES.map(function (c) {
    return '<tr><td>' + esc_(c) + '</td><td>' + (getConfig_('QUOTA ' + c) || '') + '</td><td>' +
      sent.filter(function (r) { return r['Catégorie'] === c; }).length + '</td></tr>';
  }).join('');
  const exclReasons = excluded.map(function (r) { return esc_(r['Email'] + ' — ' + r['Commentaires']); });

  const table = rows.map(function (r) {
    const who = [r['Civilité'], r['Prénom'], r['Nom']].filter(String).join(' ') + (r['Fonction'] ? ' (' + r['Fonction'] + ')' : '');
    return '<tr><td>' + esc_(r['Entreprise']) + '</td><td>' + esc_(who || '—') + '</td><td>' + esc_(r['Email']) + '</td><td>' +
      esc_(r['Catégorie']) + '</td><td>' + link_(r['Source email']) + ' ' + link_(r['Source activité']) + '</td><td>' +
      esc_(r['Statut envoi']) + '</td><td>' + esc_(r['ID message Gmail']) + '</td></tr>';
  }).join('');

  const html =
    '<h2>Prospection du ' + esc_(today) + '</h2>' +
    '<p>Objectif : ' + max + ' mails.<br>Prospects préparés par la recherche : ' + rows.length +
    '<br><b>Mails effectivement envoyés (confirmés par Gmail) : ' + sent.length + '</b><br>Échecs : ' + failed.length +
    '<br>Prospects exclus : ' + (Number(lot['Exclus recherche'] || 0) + excluded.length) +
    ' (dont ' + (lot['Exclus recherche'] || 0) + ' pendant la recherche, ' + excluded.length + ' au contrôle final)</p>' +
    (lot['Raisons exclusions'] ? '<p><b>Raisons principales des exclusions (recherche) :</b> ' + esc_(lot['Raisons exclusions']) + '</p>' : '') +
    (exclReasons.length ? '<p><b>Exclusions au contrôle final :</b><br>' + exclReasons.join('<br>') + '</p>' : '') +
    '<h3>Répartition par catégorie</h3><table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>Catégorie</th><th>Objectif</th><th>Envoyés</th></tr>' + quotas + '</table>' +
    (lot['Écarts répartition'] ? '<p><b>Écarts de répartition :</b> ' + esc_(lot['Écarts répartition']) + '</p>' : '') +
    '<h3>Détail des prospects</h3><table border="1" cellpadding="4" style="border-collapse:collapse;font-size:12px"><tr><th>Entreprise</th><th>Interlocuteur</th><th>Adresse</th><th>Catégorie</th><th>Sources</th><th>Statut</th><th>ID Gmail</th></tr>' +
    (table || '<tr><td colspan="7">Aucun prospect</td></tr>') + '</table>' +
    '<h3>Problèmes techniques</h3><p>' + (problems.length ? problems.map(esc_).join('<br>') : 'Aucun.') + '</p>' +
    '<p style="color:#666">Registre : ' + getSpreadsheet_().getUrl() + '</p>';

  const msg = GmailApp.createDraft(getConfig_('EMAIL_BILAN'), subject, 'Voir la version HTML.', { htmlBody: html, name: getConfig_('NOM_EXPEDITEUR') || 'Nathan' }).send();
  setByRow_('Lots', lot.__row, { 'Bilan envoyé': msg.getId(), 'Horodatage': new Date() });
}

function envoyerBilanHebdo() {
  const now = new Date();
  const dow = Number(fmt_(now, 'u')); // 1 = lundi … 7 = dimanche
  const monday = new Date(now.getTime() - (dow - 1) * 86400000);
  const mon = fmt_(monday, 'yyyy-MM-dd'), sun = fmt_(now, 'yyyy-MM-dd');
  const subject = 'Bilan hebdomadaire prospection tournage — ' + mon + ' au ' + sun;
  if (GmailApp.search('in:sent subject:"' + subject + '"', 0, 1).length) return;
  try { syncReponses(); } catch (e) { Logger.log(e); }

  const inWeek = function (v) { const d = dayOf_(v); return d >= mon && d <= sun; };
  const all = readTab_('Prospects').rows;
  const cohort = all.filter(function (r) { return r['Statut envoi'] === 'Mail envoyé' && inWeek(r['Date envoi']); });
  const n = cohort.length;
  const rep = readTab_('Réponses').rows;
  const ids = {}; cohort.forEach(function (r) { ids[r['ID']] = true; });
  const humanIds = {};
  rep.forEach(function (r) { if (ids[r['ID prospect']] && (r['Type'] === 'Humain' || r['Type'] === 'Désinscription')) humanIds[r['ID prospect']] = true; });
  cohort.forEach(function (r) { if (HUMAN_STATUSES.indexOf(r['Statut commercial']) !== -1) humanIds[r['ID']] = true; });
  const count = function (f) { return cohort.filter(f).length; };
  const st = function (s) { return count(function (r) { return r['Statut commercial'] === s; }); };
  const pct = function (a, b) { return b ? (100 * a / b).toFixed(1) + ' % (' + a + ' / ' + b + ')' : 'n/a (dénominateur nul)'; };
  const human = Object.keys(humanIds).length;
  const positive = count(function (r) { return POSITIVE_STATUSES.indexOf(r['Statut commercial']) !== -1; });
  const visits = count(function (r) { return r['Statut commercial'] === 'Demande de visite' || String(r['Demande visite']).toLowerCase() === 'oui'; });
  const bookings = count(function (r) { return r['Statut commercial'] === 'Réservation confirmée' || String(r['Réservation']).toLowerCase() === 'oui'; });
  const bounces = count(function (r) { return String(r['Adresse invalide']).toLowerCase() === 'oui'; });
  const companies = {}; cohort.forEach(function (r) { companies[normCompany_(r['Entreprise']) || r['Email']] = true; });
  const failures = all.filter(function (r) { return r['Statut envoi'] === "Échec d'envoi" && inWeek(r['Date lot']); }).length;
  const repWeek = rep.filter(function (r) { return inWeek(r['Date']); });

  const perDay = {}; cohort.forEach(function (r) { const d = dayOf_(r['Date envoi']); perDay[d] = (perDay[d] || 0) + 1; });
  const dayRows = Object.keys(perDay).sort().map(function (d) { return '<tr><td>' + d + '</td><td>' + perDay[d] + '</td></tr>'; }).join('');
  const catRows = CATEGORIES.map(function (c) {
    const sub = cohort.filter(function (r) { return r['Catégorie'] === c; });
    const h = sub.filter(function (r) { return humanIds[r['ID']]; }).length;
    const p = sub.filter(function (r) { return POSITIVE_STATUSES.indexOf(r['Statut commercial']) !== -1; }).length;
    return '<tr><td>' + esc_(c) + '</td><td>' + sub.length + '</td><td>' + h + '</td><td>' + p + '</td></tr>';
  }).join('');

  const analysisRow = readTab_('Bilans hebdo').rows.find(function (r) { return dayOf_(r['Semaine (lundi)']) === mon; });
  const analysis = analysisRow && analysisRow['Analyse'] ? esc_(analysisRow['Analyse']).replace(/\n/g, '<br>')
    : '<i>Analyse qualitative non disponible : la tâche d’analyse hebdomadaire n’a pas écrit de texte pour cette semaine.</i>';

  const html =
    '<h2>Bilan hebdomadaire — semaine du ' + mon + ' au ' + sun + '</h2>' +
    '<h3>Indicateurs quantitatifs (cohorte : prospects contactés cette semaine)</h3><ul>' +
    '<li>Mails envoyés : <b>' + n + '</b> (objectif ' + 7 * Number(getConfig_('MAX_PAR_JOUR') || 20) + ')</li>' +
    '<li>Entreprises distinctes contactées : ' + Object.keys(companies).length + '</li>' +
    '<li>Prospects ayant répondu humainement : ' + human + '</li>' +
    '<li>Réponses automatiques : ' + st('Réponse automatique') + '</li>' +
    '<li>Réponses positives (tout intérêt commercial) : ' + positive + '</li>' +
    '<li>Réponses négatives : ' + st('Réponse négative') + '</li>' +
    "<li>Demandes d'informations : " + st("Demande d'informations") + '</li>' +
    '<li>Demandes de visite : ' + visits + '</li>' +
    '<li>Demandes de devis : ' + count(function (r) { return r['Statut commercial'] === 'Demande de devis' || String(r['Demande devis']).toLowerCase() === 'oui'; }) + '</li>' +
    '<li>Réservations confirmées : ' + bookings + '</li>' +
    '<li>Désinscriptions : ' + st('Désinscrit') + '</li>' +
    '<li>Adresses invalides (rebonds) : ' + bounces + '</li>' +
    "<li>Échecs techniques d'envoi : " + failures + '</li>' +
    '<li>Messages reçus cette semaine, toutes cohortes confondues : ' + repWeek.length +
    ' (dont humains : ' + repWeek.filter(function (r) { return r['Type'] === 'Humain' || r['Type'] === 'Désinscription'; }).length + ')</li></ul>' +
    '<h3>Taux (dénominateur = prospects contactés cette semaine, sauf rebond = mails envoyés)</h3><ul>' +
    '<li>Taux de réponse : ' + pct(human, n) + '</li>' +
    '<li>Taux de réponse positive : ' + pct(positive, n) + '</li>' +
    '<li>Taux de rebond : ' + pct(bounces, n) + '</li>' +
    '<li>Taux de demande de visite : ' + pct(visits, n) + '</li>' +
    '<li>Taux de conversion en réservation : ' + pct(bookings, n) + '</li></ul>' +
    '<p style="color:#666">Le taux d’ouverture n’est pas mesurable avec cette configuration. Les prospects contactés en fin de semaine ont eu moins de temps pour répondre.</p>' +
    '<h3>Envois par jour</h3><table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>Jour</th><th>Envoyés</th></tr>' + dayRows + '</table>' +
    '<h3>Par catégorie</h3><table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>Catégorie</th><th>Envoyés</th><th>Réponses humaines</th><th>Positives</th></tr>' + catRows + '</table>' +
    '<h3>Analyse qualitative</h3><p>' + analysis + '</p>' +
    '<p style="color:#666">Registre : ' + getSpreadsheet_().getUrl() + '</p>';

  const msg = GmailApp.createDraft(getConfig_('EMAIL_BILAN'), subject, 'Voir la version HTML.', { htmlBody: html, name: getConfig_('NOM_EXPEDITEUR') || 'Nathan' }).send();
  if (analysisRow) setByRow_('Bilans hebdo', analysisRow.__row, { 'Envoyé': msg.getId() });
  else appendObj_('Bilans hebdo', { 'Semaine (lundi)': mon, 'Analyse': '', 'Rédigé le': '', 'Envoyé': msg.getId() });
}

/* ======================================================================
 * Utilitaires Sheet
 * ====================================================================== */

function getSpreadsheet_(create) {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('SPREADSHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  if (!create) throw new Error('Registre non initialisé : lancer setup()');
  const ss = SpreadsheetApp.create(SHEET_NAME);
  ss.setSpreadsheetTimeZone(TZ);
  props.setProperty('SPREADSHEET_ID', ss.getId());
  return ss;
}

function readTab_(name) {
  const sh = getSpreadsheet_().getSheetByName(name);
  const values = sh.getDataRange().getValues();
  const headers = values[0];
  const rows = values.slice(1).map(function (v, i) {
    const o = { __row: i + 2 };
    headers.forEach(function (h, j) { o[h] = v[j]; });
    return o;
  });
  return { sheet: sh, headers: headers, rows: rows };
}

function setByRow_(name, row, obj) {
  const sh = getSpreadsheet_().getSheetByName(name);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  Object.keys(obj).forEach(function (k) {
    const c = headers.indexOf(k);
    if (c !== -1) sh.getRange(row, c + 1).setValue(obj[k]);
  });
}

function setByKey_(name, key, row, obj) { setByRow_(name, row, obj); }

function appendObj_(name, obj) {
  const sh = getSpreadsheet_().getSheetByName(name);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.appendRow(headers.map(function (h) { return obj[h] !== undefined ? obj[h] : ''; }));
}

function getConfig_(key) {
  const r = readTab_('Config').rows.find(function (x) { return x['Clé'] === key; });
  return r ? String(r['Valeur']).trim() : '';
}

function setConfig_(key, value) {
  const r = readTab_('Config').rows.find(function (x) { return x['Clé'] === key; });
  if (r) setByRow_('Config', r.__row, { 'Valeur': value });
}

/* ======================================================================
 * Utilitaires divers
 * ====================================================================== */

function fmt_(d, f) { return Utilities.formatDate(d, TZ, f); }
function fmtCell_(v) { return v instanceof Date ? fmt_(v, 'yyyy-MM-dd HH:mm') : String(v || '').trim(); }
function dayOf_(v) { return fmtCell_(v).slice(0, 10); }
function normEmail_(e) { return String(e || '').trim().toLowerCase(); }
function extractEmails_(s) { return (String(s).toLowerCase().match(/[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || []); }
function appendNote_(a, b) { return a ? a + ' | ' + b : b; }
function normCompany_(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(sas|sarl|sa|eurl|les|la|le|l|the)\b/g, ' ').replace(/[^a-z0-9]/g, '');
}
function esc_(s) { return String(s === undefined || s === null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function link_(u) { u = String(u || '').trim(); return /^https?:\/\//.test(u) ? '<a href="' + esc_(u) + '">source</a>' : esc_(u); }
