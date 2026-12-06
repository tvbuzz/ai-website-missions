// The kinds of business a site's settings may name for its schema data (organization.type),
// in schema.org's own words. Google asks for the most specific type that fits: a restaurant
// is a Restaurant, a firm of solicitors a LegalService, a dental practice a Dentist. Without
// one the business is an Organization, as before.
//
// A place is a business with a door that people come to (schema.org's LocalBusiness and its
// kinds): only a place takes opening hours in its schema data, and Google reads one only with
// its address. The other kinds are organisations with no door of that sort.
export const PLACES = [
  'LocalBusiness',
  'Restaurant', 'Bakery', 'CafeOrCoffeeShop', 'BarOrPub', 'FastFoodRestaurant', 'IceCreamShop', 'Winery', 'Brewery',
  'Store', 'BookStore', 'ClothingStore', 'Florist', 'FurnitureStore', 'GardenStore', 'GroceryStore', 'HardwareStore', 'JewelryStore', 'PetStore', 'ShoeStore', 'SportingGoodsStore', 'ToyStore',
  'ProfessionalService', 'LegalService', 'Notary', 'AccountingService', 'FinancialService', 'InsuranceAgency', 'RealEstateAgent', 'TravelAgency', 'EmploymentAgency',
  'Dentist', 'Physician', 'MedicalClinic', 'Optician', 'Pharmacy', 'VeterinaryCare',
  'HealthClub', 'BeautySalon', 'HairSalon', 'NailSalon', 'DaySpa', 'TattooParlor',
  'Plumber', 'Electrician', 'Locksmith', 'RoofingContractor', 'HVACBusiness', 'GeneralContractor', 'HousePainter', 'MovingCompany',
  'AutoRepair', 'AutoDealer', 'ChildCare', 'LodgingBusiness', 'Hotel', 'BedAndBreakfast',
];
export const OTHERS = ['Organization', 'Corporation', 'NGO', 'EducationalOrganization', 'OnlineBusiness', 'OnlineStore'];
export const BUSINESS_TYPES = [...OTHERS, ...PLACES];

export const isPlace = (type) => PLACES.includes(type);
// True for a node that stands for the business: an Organization or one of the kinds above.
export const isBusinessNode = (node) => [].concat(node?.['@type'] ?? []).some((t) => BUSINESS_TYPES.includes(t));

// The days of the week, in schema.org's words and in the week's order.
export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
