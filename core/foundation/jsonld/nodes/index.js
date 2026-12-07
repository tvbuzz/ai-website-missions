// Every schema type the core knows, in the order the nodes appear in a page's graph.
// To add a type: write one file like the ones beside this, and add it to this list.
import { createRegistry } from '../registry.js';
import organization from './organization.js';
import website from './website.js';
import webpage from './webpage.js';
import breadcrumb from './breadcrumb.js';
import service from './service.js';
import blog from './blog.js';
import itemlist from './itemlist.js';
import blogposting from './blogposting.js';
import team from './team.js';
import person from './person.js';
import faq from './faq.js';
import casestudy from './casestudy.js';

export const defaultRegistry = () => createRegistry([organization, website, webpage, breadcrumb, service, blog, itemlist, blogposting, casestudy, team, person, faq]);
