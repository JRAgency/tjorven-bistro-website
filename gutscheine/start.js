import { $, api, starte } from '/gutscheine/kern.js';

// Bleibt die nächtliche Sicherung aus, sieht es jeder – nicht erst, wer die Verwaltung öffnet. Nur ein Hinweis: Ist die
// Auskunft nicht zu bekommen, bleibt die Seite wie sie ist.
const pruefe = () => api('sicherungsstand').then(({ fehlt }) => { $('sicherungHinweis').hidden = !fehlt; }, () => {});

starte({ bereit: pruefe, erneut: pruefe });
