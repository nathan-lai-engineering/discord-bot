/*
Discord bot created for funsies.
https://discord.com/oauth2/authorize?client_id=617027534042693664&scope=bot
*/

// =============================================================
// EXTERNAL FILES
// =============================================================
const fs = require("fs");
const path = require("path");
const Discord = require("discord.js");
const {log, logDebug} = require('./utils/log');
// const {oracleQuery, getOracleCredentials} = require('./utils/oracle');
require('dotenv/config');

process.on('unhandledRejection', (error) => console.error('[UNHANDLED REJECTION]', error));
process.on('uncaughtException', (error) => console.error('[UNCAUGHT EXCEPTION]', error));

// =============================================================
// CLIENT INITIALIZATION
// =============================================================
const client = new Discord.Client({
  intents:[
    Discord.GatewayIntentBits.Guilds,
		Discord.GatewayIntentBits.GuildMessages,
		Discord.GatewayIntentBits.MessageContent,
    Discord.GatewayIntentBits.GuildVoiceStates,
    Discord.GatewayIntentBits.GuildMembers,
    Discord.GatewayIntentBits.MessageContent,
]
});


client.on('error', console.error);

// load login details for global usage
// client.dbLogin = getOracleCredentials();
client.debugMode = true;
// client.enabledModules = ['riot', 'tiktok', 'holidays', 'birthday', 'translate', 'vc_alert', 'distube'];
client.enabledModules = ['birthday', 'riot', 'holidays', 'translate', 'distube'];
if("NATHANLAI_API_KEY" in process.env){
  logDebug(client, "Nathan Lai Personal API Key found.");
}
if("NATHANLAI_API_URL" in process.env){
  logDebug(client, "Nathan Lai Personal API URL found.");
}

// =============================================================
// DYNAMIC CUSTOM MODULE HANDLING
// =============================================================
// get paths of all modules that are enabled
const modulePath = path.join(__dirname, 'bot_modules');
let modules = [];
for(let moduleName of fs.readdirSync(modulePath)){
  if(client.enabledModules.includes(moduleName)){
    modules.push(path.join(modulePath, moduleName));
  }
}

// =============================================================
// DYNAMIC COMMAND HANDLING
// =============================================================
client.commands = new Discord.Collection();
const commandJSONs = [];

// full paths of default available commands
const commandsPath = path.join(__dirname, 'commands');
const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));
var commandsFullPaths = commandFiles.map((file) => path.join(commandsPath, file));

// full paths of module specific commands
for(let moduleFullPath of modules){
  let moduleCommandsPath = path.join(moduleFullPath, 'commands');
  if(fs.existsSync(moduleCommandsPath)){
    let moduleCommandFilesDir = fs.readdirSync(moduleCommandsPath);
    if(moduleCommandFilesDir.length > 0){
      let moduleCommandFiles = moduleCommandFilesDir.filter(file => file.endsWith('.js'));
      commandsFullPaths = commandsFullPaths.concat(moduleCommandFiles.map((file) => path.join(moduleCommandsPath, file)));
    }
  }
}

// loading all commands
for (const filePath of commandsFullPaths) {
	let command = require(filePath);
  commandJSONs.push(command.data.toJSON());
	if ('data' in command && 'execute' in command) {
		client.commands.set(command.data.name, command);
	}
}

if(client.debugMode)
  console.log(client.commands.map((command) => command.data.name));

// =============================================================
// BOT OPERATION
// =============================================================
// oracleQuery(`SELECT * FROM api_keys`, undefined, undefined, client).then(res => {
getApiKeys().then(([discord, deepl, league, tft]) => {
  // load api keys from nathanlai-api
  client.apiKeys = {discord, deepl, league, tft};
  // client.apiKeys = {};
  // for(let apiKey of res.rows){
  //   client.apiKeys[apiKey[0]] = apiKey[1];
  // }

  logDebug(client, 'API keys loaded');

  // Completely loads the modules
  for(let modulePath of modules){
    let moduleFullPath = path.join(modulePath, 'module.js');
    let module = require(moduleFullPath);
    module.load(client);
  }
  logDebug(client, 'Loaded modules: ' + client.enabledModules);

  // READY
  client.on("ready", () => {
    log('Bot connected!');
    client.user.setPresence({
      activities: [{name: 'Doing a little trolling'}],
      status: 'online'
    });
    deployCommands(client);
  });


  // =============================================================
  // COMMAND EXECUTION
  // =============================================================
  client.on(Discord.Events.InteractionCreate, async interaction => {
    // read the message
    if (!interaction.isChatInputCommand())
      return;

    // check for existing command
    const command = interaction.client.commands.get(interaction.commandName);
    if (!command) {
      console.error(`No command matching ${interaction.commandName} was found.`);
      return;
    }
  
    // try executing command
    try {
      let commandString = interaction.commandName;
      if(interaction.options.getSubcommand(false) != null)
        commandString += " " + interaction.options.getSubcommand();
      if(interaction.options.data.length){
        for(let option of interaction.options.data){
          if("value" in option)
            commandString += ` ${option.name}:${option.value}`;
        }
      }
      logDebug(client, `EXECUTING COMMAND: ${interaction.user.username} => ${commandString}`);
      await command.execute(interaction);
    } catch (error) {
      console.error(error);
    }
  });

  client.on(Discord.Events.GuildMemberAdd, (member) => {
    log(`${member.username} just joined!`);
    if(member.id == 307392635918614528){
      member.guild.roles.fetch('865415590026280981').then(role => member.roles.add(role));
    }
  });

  // BOT LOGIN
  client.login(client.apiKeys['discord']).catch(console.error);
});

/**
 * Gets all api keys, retrying with exponential backoff capped at 1 minute
 */
async function getApiKeys(){
  let delay = 1000;
  while(true){
    try{
      return await Promise.all(['discord', 'deepl', 'league', 'tft'].map(getApiKey));
    }
    catch(error){
      log(`Failed to get API keys, retrying in ${delay / 1000}s: ${error.message}`);
      await new Promise(resolve => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 60000);
    }
  }
}

/**
 * Gets an api key from the private nathanlai-api
 * @param {*} name 
 */
async function getApiKey(name){
  const res = await fetch(new URL(`/api_key?name=${name}`, process.env.NATHANLAI_PRIVATE_API_URL));
  if(!res.ok)
    throw new Error(`API key ${name} failed (${res.status})`);
  return (await res.text()).replace(/^"|"$/g, '');
}

/**
 * Dynamically deploy commands using stored data from database
 * @param {*} client 
 */
async function deployCommands(client){
  const clientId = client.user.id;
  const token = client.apiKeys['discord'];

  client.guilds.fetch().then((guilds)=>{
    log(`Started refreshing ${commandJSONs.length} application (/) commands.`);
    for(let guildId of guilds.keys()){

      // Construct and prepare an instance of the REST module
      const rest = new Discord.REST({ version: '10' }).setToken(token);

      // The put method is used to fully refresh all commands in the guild with the current set
      rest.put(
        Discord.Routes.applicationGuildCommands(clientId, guildId),
        { body: commandJSONs },
      )
      .then(data => log(`Successfully reloaded ${data.length} application (/) commands in guild: ${guildId}`))
      .catch(console.error);
    }
  });

}