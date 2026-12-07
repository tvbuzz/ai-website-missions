// The invented panels, in the order a run takes them. Every person and business here is made up.
import { PANEL as larchmere } from './larchmere.js';
import { PANEL as hallamVoss } from './hallam-voss.js';
import { PANEL as brightwake } from './brightwake.js';
import { PANEL as carrowDental } from './carrow-dental.js';
import { PANEL as thornfield } from './thornfield.js';
import { PANEL as sablehurst } from './sablehurst.js';
import { PANEL as quayside } from './quayside.js';

export const PANELS = [larchmere, hallamVoss, brightwake, carrowDental, thornfield, sablehurst, quayside];
export const panelById = (id) => PANELS.find((p) => p.id === id);
