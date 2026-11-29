// Category bank. Every category owns its words; a term may appear in more than
// one category on purpose (Salsa, Scales, Shadow) so higher levels can be
// deliberately ambiguous. Ids are stable: they end up in saved games and in the
// precomputed level manifest, so never renumber or reuse one.

export const CATEGORIES = [
  // Cinema
  { id: "cinema-horror", title: "Horror", theme: "Cinema", words: ["Scream", "Ghost", "Coffin", "Vampire", "Fangs", "Shadow"] },
  { id: "cinema-comedy", title: "Comedy", theme: "Cinema", words: ["Joke", "Gag", "Laugh", "Standup", "Punchline"] },
  { id: "cinema-drama", title: "Drama", theme: "Cinema", words: ["Tear", "Conflict", "Tragedy", "Monologue"] },
  { id: "cinema-animation", title: "Animation", theme: "Cinema", words: ["Cartoon", "Frames", "Doodle", "Pixel", "Sketch"] },
  { id: "cinema-action", title: "Action", theme: "Cinema", words: ["Chase", "Stunt", "Explosion", "Pursuit"] },
  { id: "cinema-romance", title: "Romance", theme: "Cinema", words: ["Kiss", "Roses", "Proposal", "Candlelight"] },

  // Pets
  { id: "pets-dogs", title: "Dogs", theme: "Pets", words: ["Bark", "Leash", "Fetch", "Kennel", "Bone"] },
  { id: "pets-cats", title: "Cats", theme: "Pets", words: ["Purr", "Whiskers", "Litter", "Meow", "Claws"] },
  { id: "pets-birds", title: "Birds", theme: "Pets", words: ["Beak", "Feather", "Perch", "Chirp", "Aviary"] },
  { id: "pets-fish", title: "Fish", theme: "Pets", words: ["Tank", "Fins", "Gill", "Bubble", "School"] },
  { id: "pets-rodents", title: "Rodents", theme: "Pets", words: ["Hamster", "Wheel", "Nibble", "Burrow", "Cheek"] },
  { id: "pets-reptiles", title: "Reptiles", theme: "Pets", words: ["Gecko", "Basking", "Molt", "Scales"] },

  // Food
  { id: "food-mexican", title: "Mexican", theme: "Food", words: ["Salsa", "Taco", "Burrito", "Nacho", "Guac"] },
  { id: "food-italian", title: "Italian", theme: "Food", words: ["Pasta", "Pizza", "Pesto", "Risotto", "Gnocchi"] },
  { id: "food-breakfast", title: "Breakfast", theme: "Food", words: ["Waffle", "Bacon", "Omelet", "Toast", "Cereal"] },
  { id: "food-desserts", title: "Desserts", theme: "Food", words: ["Brownie", "Sundae", "Truffle", "Custard", "Sorbet"] },
  { id: "food-spices", title: "Spices", theme: "Food", words: ["Cumin", "Paprika", "Basil", "Ginger", "Saffron"] },
  { id: "food-fruit", title: "Fruit", theme: "Food", words: ["Mango", "Peach", "Pear", "Plum", "Cherry"] },

  // Music
  { id: "music-dances", title: "Dances", theme: "Music", words: ["Salsa", "Tango", "Waltz", "Samba", "Ballet"] },
  { id: "music-instruments", title: "Instruments", theme: "Music", words: ["Guitar", "Cello", "Trumpet", "Snare", "Flute"] },
  { id: "music-genres", title: "Genres", theme: "Music", words: ["Jazz", "Blues", "Techno", "Reggae", "Opera"] },
  { id: "music-concert", title: "Concert", theme: "Music", words: ["Stage", "Encore", "Ticket", "Crowd", "Spotlight"] },

  // Travel
  { id: "travel-airport", title: "Airport", theme: "Travel", words: ["Runway", "Passport", "Boarding", "Luggage", "Customs"] },
  { id: "travel-beach", title: "Beach", theme: "Travel", words: ["Sand", "Surf", "Towel", "Shell", "Wave"] },
  { id: "travel-camping", title: "Camping", theme: "Travel", words: ["Tent", "Marshmallow", "Trail", "Lantern", "Compass"] },
  { id: "travel-hotel", title: "Hotel", theme: "Travel", words: ["Lobby", "Suite", "Concierge", "Vacancy", "Keycard"] },
  { id: "travel-roadtrip", title: "Road Trip", theme: "Travel", words: ["Highway", "Diner", "Motel", "Detour", "Map"] },

  // Science
  { id: "science-space", title: "Space", theme: "Science", words: ["Comet", "Orbit", "Nebula", "Rocket", "Meteor"] },
  { id: "science-chemistry", title: "Chemistry", theme: "Science", words: ["Beaker", "Molecule", "Acid", "Catalyst", "Isotope"] },
  { id: "science-biology", title: "Biology", theme: "Science", words: ["Cell", "Enzyme", "Mitosis", "Tissue", "Organ"] },
  { id: "science-physics", title: "Physics", theme: "Science", words: ["Gravity", "Friction", "Photon", "Voltage", "Inertia"] },
  { id: "science-lab", title: "Lab", theme: "Science", words: ["Goggles", "Pipette", "Bunsen", "Sample", "Gloves"] },

  // Sports
  { id: "sports-soccer", title: "Soccer", theme: "Sports", words: ["Goal", "Referee", "Cleats", "Penalty", "Corner"] },
  { id: "sports-tennis", title: "Tennis", theme: "Sports", words: ["Racket", "Deuce", "Serve", "Baseline", "Volley"] },
  { id: "sports-basketball", title: "Basketball", theme: "Sports", words: ["Dunk", "Rebound", "Dribble", "Hoop", "Assist"] },
  { id: "sports-baseball", title: "Baseball", theme: "Sports", words: ["Pitcher", "Homerun", "Dugout", "Umpire", "Glove"] },
  { id: "sports-olympics", title: "Olympics", theme: "Sports", words: ["Medal", "Podium", "Torch", "Relay", "Sprint"] },

  // Weather
  { id: "weather-rain", title: "Rain", theme: "Weather", words: ["Drizzle", "Puddle", "Umbrella", "Rainbow", "Downpour"] },
  { id: "weather-winter", title: "Winter", theme: "Weather", words: ["Snowflake", "Blizzard", "Sled", "Frost", "Icicle"] },
  { id: "weather-storms", title: "Storms", theme: "Weather", words: ["Thunder", "Lightning", "Hurricane", "Tornado", "Hail"] },
  { id: "weather-heat", title: "Heat", theme: "Weather", words: ["Heatwave", "Sunburn", "Shade", "Drought", "Sweat"] },

  // School
  { id: "school-subjects", title: "Subjects", theme: "School", words: ["Algebra", "History", "Poetry", "Civics", "Calculus"] },
  { id: "school-supplies", title: "Supplies", theme: "School", words: ["Pencil", "Eraser", "Compass", "Binder", "Ruler"] },
  { id: "school-people", title: "People", theme: "School", words: ["Teacher", "Principal", "Janitor", "Coach", "Tutor"] },
  { id: "school-rooms", title: "Rooms", theme: "School", words: ["Library", "Gym", "Cafeteria", "Lab", "Office"] },

  // Ocean
  { id: "ocean-creatures", title: "Creatures", theme: "Ocean", words: ["Octopus", "Dolphin", "Jellyfish", "Urchin", "Ray"] },
  { id: "ocean-reef", title: "Reef", theme: "Ocean", words: ["Coral", "Anemone", "Sponge", "Clownfish", "Wrasse"] },
  { id: "ocean-deep", title: "Deep Sea", theme: "Ocean", words: ["Trench", "Angler", "Glow", "Pressure", "Abyss"] },
  { id: "ocean-boats", title: "Boats", theme: "Ocean", words: ["Sail", "Anchor", "Helm", "Dock", "Harbor"] },

  // House
  { id: "house-kitchen", title: "Kitchen", theme: "House", words: ["Spatula", "Kettle", "Fridge", "Blender", "Ladle"] },
  { id: "house-garden", title: "Garden", theme: "House", words: ["Trowel", "Seedling", "Compost", "Trellis", "Mulch"] },
  { id: "house-garage", title: "Garage", theme: "House", words: ["Wrench", "Tire", "Toolbox", "Sparkplug", "Jack"] },
  { id: "house-bathroom", title: "Bathroom", theme: "House", words: ["Faucet", "Mirror", "Soap", "Tile", "Loofah"] },
  { id: "house-closet", title: "Closet", theme: "House", words: ["Hanger", "Socks", "Shelf", "Drawer", "Scarf"] },

  // Fantasy
  { id: "fantasy-dragons", title: "Dragons", theme: "Fantasy", words: ["Scales", "Wings", "Hoard", "Flame", "Talon"] },
  { id: "fantasy-magic", title: "Magic", theme: "Fantasy", words: ["Wand", "Potion", "Spell", "Rune", "Portal"] },
  { id: "fantasy-kingdoms", title: "Kingdoms", theme: "Fantasy", words: ["Castle", "Throne", "Knight", "Banner", "Moat"] },
  { id: "fantasy-creatures", title: "Creatures", theme: "Fantasy", words: ["Goblin", "Griffin", "Unicorn", "Troll", "Fairy"] },

  // Internet
  { id: "internet-coding", title: "Coding", theme: "Internet", words: ["Function", "Variable", "Loop", "Syntax", "Debug"] },
  { id: "internet-social", title: "Social", theme: "Internet", words: ["Hashtag", "Follower", "Meme", "Viral", "Feed"] },
  { id: "internet-hardware", title: "Hardware", theme: "Internet", words: ["Keyboard", "Mouse", "Monitor", "Router", "Cable"] },
  { id: "internet-email", title: "Email", theme: "Internet", words: ["Inbox", "Reply", "Spam", "Subject", "Draft"] },

  // Nature
  { id: "nature-flowers", title: "Flowers", theme: "Nature", words: ["Rose", "Tulip", "Daisy", "Orchid", "Lily"] },
  { id: "nature-trees", title: "Trees", theme: "Nature", words: ["Oak", "Pine", "Maple", "Willow", "Birch"] },
  { id: "nature-mountains", title: "Mountains", theme: "Nature", words: ["Peak", "Summit", "Ridge", "Cliff", "Valley"] },
  { id: "nature-rivers", title: "Rivers", theme: "Nature", words: ["Stream", "Rapids", "Delta", "Current", "Brook"] },
  { id: "nature-desert", title: "Desert", theme: "Nature", words: ["Dune", "Cactus", "Oasis", "Sandstorm", "Camel"] },

  // Animals
  { id: "animals-safari", title: "Safari", theme: "Animals", words: ["Lion", "Zebra", "Giraffe", "Elephant", "Rhino"] },
  { id: "animals-farm", title: "Farm", theme: "Animals", words: ["Cow", "Pig", "Chicken", "Sheep", "Goat"] },
  { id: "animals-insects", title: "Insects", theme: "Animals", words: ["Beetle", "Ant", "Moth", "Cricket", "Wasp"] },
  { id: "animals-arctic", title: "Arctic", theme: "Animals", words: ["Walrus", "Seal", "Penguin", "Narwhal", "Muskox"] },
  { id: "animals-forest", title: "Forest", theme: "Animals", words: ["Deer", "Fox", "Owl", "Badger", "Squirrel"] },

  // Games
  { id: "games-board", title: "Board Games", theme: "Games", words: ["Chess", "Checkers", "Scrabble", "Monopoly", "Backgammon"] },
  { id: "games-cards", title: "Card Games", theme: "Games", words: ["Poker", "Bridge", "Rummy", "Hearts", "Snap"] },
  { id: "games-arcade", title: "Arcade", theme: "Games", words: ["Joystick", "Token", "Highscore", "Coin", "Cabinet"] },
  { id: "games-puzzles", title: "Puzzles", theme: "Games", words: ["Jigsaw", "Sudoku", "Riddle", "Maze", "Crossword"] },
  { id: "games-toys", title: "Toys", theme: "Games", words: ["Doll", "Kite", "Marbles", "Top", "Yo-yo"] },

  // Clothes
  { id: "clothes-tops", title: "Tops", theme: "Clothes", words: ["Shirt", "Sweater", "Jacket", "Vest", "Blouse"] },
  { id: "clothes-footwear", title: "Footwear", theme: "Clothes", words: ["Boot", "Sneaker", "Sandal", "Slipper", "Heel"] },
  { id: "clothes-hats", title: "Hats", theme: "Clothes", words: ["Cap", "Beanie", "Fedora", "Helmet", "Beret"] },
  { id: "clothes-fabric", title: "Fabric", theme: "Clothes", words: ["Cotton", "Silk", "Wool", "Linen", "Denim"] },

  // Buildings
  { id: "buildings-city", title: "City", theme: "Buildings", words: ["Tower", "Plaza", "Avenue", "Skyscraper", "Fountain"] },
  { id: "buildings-home", title: "Home", theme: "Buildings", words: ["Roof", "Porch", "Chimney", "Fence", "Attic"] },
  { id: "buildings-ancient", title: "Ancient", theme: "Buildings", words: ["Pyramid", "Temple", "Colosseum", "Ruins", "Obelisk"] },
  { id: "buildings-stations", title: "Stations", theme: "Buildings", words: ["Platform", "Terminal", "Gate", "Tunnel", "Depot"] },

  // Body
  { id: "body-face", title: "Face", theme: "Body", words: ["Nose", "Eyelash", "Nostril", "Chin", "Brow"] },
  { id: "body-hands", title: "Hands", theme: "Body", words: ["Thumb", "Knuckle", "Palm", "Wrist", "Fingernail"] },
  { id: "body-organs", title: "Organs", theme: "Body", words: ["Heart", "Liver", "Lung", "Kidney", "Brain"] },
  { id: "body-bones", title: "Bones", theme: "Body", words: ["Skull", "Rib", "Spine", "Femur", "Jaw"] },

  // Cosmos
  { id: "cosmos-planets", title: "Planets", theme: "Cosmos", words: ["Mars", "Venus", "Jupiter", "Saturn", "Neptune"] },
  { id: "cosmos-moon", title: "Moon", theme: "Cosmos", words: ["Crater", "Eclipse", "Tide", "Lunar", "Phase"] },
  { id: "cosmos-stars", title: "Stars", theme: "Cosmos", words: ["Nova", "Pulsar", "Galaxy", "Quasar", "Constellation"] },
  { id: "cosmos-explore", title: "Exploration", theme: "Cosmos", words: ["Probe", "Rover", "Lander", "Astronaut", "Suit"] },

  // Transport
  { id: "transport-trains", title: "Trains", theme: "Transport", words: ["Locomotive", "Caboose", "Rail", "Sleeper", "Conductor"] },
  { id: "transport-planes", title: "Planes", theme: "Transport", words: ["Cockpit", "Wing", "Jetway", "Fuselage", "Propeller"] },
  { id: "transport-trucks", title: "Trucks", theme: "Transport", words: ["Flatbed", "Trailer", "Cargo", "Diesel", "Hauler"] },
  { id: "transport-bikes", title: "Bikes", theme: "Transport", words: ["Pedal", "Chain", "Spoke", "Saddle", "Bell"] },

  // Food (fills out an existing theme)
  { id: "food-cheese", title: "Cheese", theme: "Food", words: ["Cheddar", "Brie", "Gouda", "Feta", "Swiss"] },
  { id: "food-bread", title: "Bread", theme: "Food", words: ["Baguette", "Sourdough", "Bagel", "Croissant", "Pita"] },
  { id: "food-cocktails", title: "Cocktails", theme: "Food", words: ["Mojito", "Margarita", "Martini", "Cosmopolitan", "Negroni"] },
  { id: "food-seafood", title: "Seafood", theme: "Food", words: ["Lobster", "Shrimp", "Oyster", "Crab", "Scallop"] },

  // Science (fills out an existing theme)
  { id: "science-elements", title: "Elements", theme: "Science", words: ["Oxygen", "Carbon", "Helium", "Sodium", "Iron"] },
  { id: "science-rocks", title: "Rocks", theme: "Science", words: ["Granite", "Basalt", "Marble", "Quartz", "Slate"] },

  // Music, Cinema, Sports, Weather, House additions
  { id: "music-opera", title: "Opera", theme: "Music", words: ["Aria", "Tenor", "Chorus", "Overture", "Libretto"] },
  { id: "cinema-genres", title: "Genres", theme: "Cinema", words: ["Western", "Musical", "Thriller", "Documentary", "Noir"] },
  { id: "sports-golf", title: "Golf", theme: "Sports", words: ["Birdie", "Bogey", "Caddie", "Putter", "Fairway"] },
  { id: "sports-hockey", title: "Hockey", theme: "Sports", words: ["Puck", "Stick", "Rink", "Goalie", "Slap"] },
  { id: "weather-fog", title: "Fog", theme: "Weather", words: ["Mist", "Haze", "Vapor", "Dew", "Overcast"] },
  { id: "house-bedroom", title: "Bedroom", theme: "House", words: ["Pillow", "Blanket", "Mattress", "Lamp", "Alarm"] },

  // Nature
  { id: "nature-volcano", title: "Volcano", theme: "Nature", words: ["Magma", "Lava", "Vent", "Eruption", "Ash"] },
  { id: "nature-caves", title: "Caves", theme: "Nature", words: ["Stalactite", "Cavern", "Echo", "Darkness", "Grotto"] },
  { id: "nature-islands", title: "Islands", theme: "Nature", words: ["Lagoon", "Cay", "Shore", "Atoll", "Jetty"] },

  // Animals
  { id: "animals-polar", title: "Polar", theme: "Animals", words: ["Polar Bear", "Krill", "Tundra", "Waddle", "Flipper"] },
  { id: "animals-jungle", title: "Jungle", theme: "Animals", words: ["Monkey", "Toucan", "Python", "Sloth", "Jaguar"] },
  { id: "animals-nocturnal", title: "Nocturnal", theme: "Animals", words: ["Bat", "Raccoon", "Opossum", "Lynx", "Cicada"] },

  // Games
  { id: "games-chess", title: "Chess", theme: "Games", words: ["Pawn", "Rook", "Bishop", "Gambit", "Queen"] },
  { id: "games-dice", title: "Dice", theme: "Games", words: ["Cube", "Roll", "Pip", "Chance", "Tumbler"] },

  // Clothes
  { id: "clothes-jewelry", title: "Jewelry", theme: "Clothes", words: ["Necklace", "Bracelet", "Earring", "Brooch", "Ring"] },
  { id: "clothes-bags", title: "Bags", theme: "Clothes", words: ["Tote", "Purse", "Backpack", "Satchel", "Duffel"] },

  // Buildings
  { id: "buildings-schools", title: "Schools", theme: "Buildings", words: ["Chalkboard", "Desk", "Locker", "Hallway", "Playground"] },
  { id: "buildings-hospitals", title: "Hospitals", theme: "Buildings", words: ["Ward", "Nurse", "Stretcher", "Theatre", "Clinic"] },

  // Body
  { id: "body-senses", title: "Senses", theme: "Body", words: ["Sight", "Hearing", "Touch", "Taste", "Smell"] },

  // Cosmos
  { id: "cosmos-spacecraft", title: "Spacecraft", theme: "Cosmos", words: ["Capsule", "Thruster", "Payload", "Launchpad", "Gantry"] },
  { id: "cosmos-asteroids", title: "Asteroids", theme: "Cosmos", words: ["Belt", "Impact", "Bolide", "Debris", "Trajectory"] },

  // Transport
  { id: "transport-ports", title: "Ports", theme: "Transport", words: ["Crane", "Manifest", "Container", "Wharf", "Freight"] },
  { id: "transport-roads", title: "Roads", theme: "Transport", words: ["Asphalt", "Lane", "Shoulder", "Roundabout", "Merge"] },

  // Food
  { id: "food-soups", title: "Soups", theme: "Food", words: ["Broth", "Chowder", "Bisque", "Stock", "Simmer"] },
  { id: "food-herbs", title: "Herbs", theme: "Food", words: ["Thyme", "Oregano", "Parsley", "Sage", "Mint"] },
  { id: "food-vietnamese", title: "Vietnamese", theme: "Food", words: ["Pho", "Banh Mi", "Spring Roll", "Lemongrass", "Sriracha"] },

  // Science
  { id: "science-botany", title: "Botany", theme: "Science", words: ["Petal", "Stem", "Pollen", "Root", "Leaf"] },
  { id: "science-astronomy", title: "Astronomy", theme: "Science", words: ["Telescope", "Lens", "Stargazer", "Zodiac", "Horizon"] },

  // Music
  { id: "music-jazz", title: "Jazz", theme: "Music", words: ["Saxophone", "Improvisation", "Trio", "Bebop", "Crooner"] },
  { id: "music-orchestra", title: "Orchestra", theme: "Music", words: ["Timpani", "Oboe", "Baton", "Section", "Pit"] },

  // Cinema
  { id: "cinema-sets", title: "Sets", theme: "Cinema", words: ["Backdrop", "Prop", "Costume", "Soundstage", "Crew"] },

  // Sports
  { id: "sports-swimming", title: "Swimming", theme: "Sports", words: ["Stroke", "Lap", "Snorkel", "Freestyle", "Kick"] },
  { id: "sports-marathon", title: "Marathon", theme: "Sports", words: ["Mile", "Pace", "Water Stop", "Finish", "Cramp"] },

  // Weather
  { id: "weather-rainbow", title: "Rainbow", theme: "Weather", words: ["Prism", "Spectrum", "Arc", "Gradient", "Iris"] },
  { id: "weather-wind", title: "Wind", theme: "Weather", words: ["Gust", "Breeze", "Gale", "Vane", "Whirl"] },

  // House
  { id: "house-laundry", title: "Laundry", theme: "House", words: ["Basket", "Detergent", "Dryer", "Starch", "Fold"] },

];

export const CATEGORY_BY_ID = Object.freeze(
  Object.fromEntries(CATEGORIES.map((category) => [category.id, category])),
);

export const THEME_NAMES = Object.freeze(
  [...new Set(CATEGORIES.map((category) => category.theme))].sort(),
);

export const CONTENT_VERSION = 1;
