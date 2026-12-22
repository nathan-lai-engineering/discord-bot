const { SlashCommandBuilder } = require('discord.js');
const {log, logDebug} = require('../../../utils/log.js');
const axios = require('axios');
const apiPaths = require('../riotApiPaths.json');
const api = require('../../../utils/api.js');

module.exports = {
	data: new SlashCommandBuilder()
		.setName('riot')
		.setDescription('all riot games related commands')
        .addSubcommand(subcommand =>
            subcommand
                .setName('set')
                .setDescription('set the channel for riot games notifications'))
        .addSubcommand(subcommand =>
            subcommand
                .setName('register')
                .setDescription('registers your Riot username to your discord')
                .addStringOption(option =>
                    option
                        .setName('riot_id')
                        .setDescription('your riot_id')
                        .setRequired(true))
                .addStringOption(option =>
                    option
                        .setName('riot_tag')
                        .setDescription('your riot tag (after the hashtag)')
                        .setRequired(true)))
        .addSubcommand(subcommand =>
            subcommand
                .setName('toggle')
                .setDescription('toggles whether or not to track your match history')),
	async execute(interaction) {
            switch(interaction.options.getSubcommand()){
                case 'set':
                    await riotSet(interaction);
                    break;
                case 'register':
                    await riotRegister(interaction);
                    break;
                case 'toggle':
                    await riotToggle(interaction);
                    break;
                default:
                    interaction.reply({content:'What subcommand did you even try?', ephemeral: true});
            }

        
	},
};

/**
 * Sets the channel the user performed the command in as the notifcation channel for the riot tracker
 * @param {*} client 
 * @param {*} interaction 
 */
async function riotSet(interaction){

    logDebug(interaction.client, 'Updating Riot notification channel on database');
    try{
        // check if user is admin
        let account;
        try{
            account = (await api.get(`/discord/accounts/${interaction.member.id}`)).data;
        }
        catch(error){
            if(error.cause?.response?.status != 404)
                throw error;
        }
        if(!account?.discordBotAdmin)
            return interaction.reply({content: `You aren't an admin, you can't do that FlowerFool`, ephemeral: true});

        // insert guild info if doesnt exist
        await api.put(`/discord/guilds/${interaction.guild.id}`, {});

        // upsert notification channel
        await api.put(`/discord/guilds/${interaction.guild.id}/channels/riot_match_history`, {channelId: interaction.channel.id});
        return interaction.reply({content: 'Channel successfully set!', ephemeral: true});
    }
    catch(error){
        logDebug(interaction.client, error.message);
        interaction.reply({content: 'Database error.', ephemeral: true});
    }
}

/**
 * Registers a discord user to a riot account. Repeated usage only updates the account.
 * @param {*} interaction 
 */
async function riotRegister(interaction){
    logDebug(interaction.client, 'Looking up riot account of user');
    let riotIdInput = interaction.options.getString('riot_id');
    const riotTagInput = interaction.options.getString('riot_tag');
    let discordId = interaction.member.id;

    // secret method for registering someone else by including discord id
    if(riotIdInput.includes(":")){
        discordId = riotIdInput.split(":")[0];
        riotIdInput = riotIdInput.split(":")[1];
    }

    const adminDiscordId = process.env.BOT_ADMIN_DISCORD_ID;
    if(!adminDiscordId)
        return interaction.reply({content: 'Riot registration is not configured.', ephemeral: true});

    await interaction.deferReply();

    // acquire account data for both league and tft from Riot Web API
    var accountData = {
        riotId: riotIdInput,
        riotTag: riotTagInput,
        puuids: {}
    };

    // read riot web api for id, tag, and puuid
    for(let gametype in apiPaths){
        let apiPath = apiPaths[gametype]['account'];
        let apiString = `${apiPath}${encodeURIComponent(riotIdInput)}/${encodeURIComponent(riotTagInput)}`;
        try{
            let res = await axios.get(apiString, riotHeaders(interaction.client, gametype));
            let resData = res.data;
            accountData['riotId'] = resData['gameName'];
            accountData['riotTag'] = resData['tagLine'];
            accountData['puuids'][gametype] = resData['puuid'];
        }
        catch(error){
            logDebug(interaction.client, error.message);
        }
    }

    if(Object.keys(accountData['puuids']).length == 0)
        return interaction.editReply({content: `That account could not be found.`});

    try{
        await api.put(`/riot/accounts/${encodeURIComponent(accountData['riotId'])}/${encodeURIComponent(accountData['riotTag'])}`, {discordId: discordId});

        for(let gametype in accountData['puuids']){
            await api.put(`/riot/${gametype}/${accountData['puuids'][gametype]}`, {
                riotId: accountData['riotId'],
                riotTag: accountData['riotTag'],
                adminDiscordId: adminDiscordId
            });
            await updateRank(interaction.client, gametype, accountData['puuids'][gametype]);
        }

        await api.put(`/discord/guilds/${interaction.guild.id}/channels/riot_match_history/subscribers/${discordId}`, {});

        interaction.editReply({content: `You have registered to the Riot account of: ${accountData['riotId']}#${accountData['riotTag']}`});
    }
    catch(error){
        logDebug(interaction.client, error.message);
        interaction.editReply({content: 'Database error.'});
    }
}

/**
 * Toggles the Riot match tracking
 * @param {*} client 
 * @param {*} interaction 
 */
async function riotToggle(interaction){
    logDebug(interaction.client, 'Toggling Riot match history tracker');

    const subscriberRoute = `/discord/guilds/${interaction.guild.id}/channels/riot_match_history/subscribers/${interaction.member.id}`;
    try{
        // unsubscribe if subscribed, a 404 means they were not subscribed so subscribe instead
        let subscribed = false;
        try{
            await api.delete(subscriberRoute);
        }
        catch(error){
            if(error.cause?.response?.status != 404)
                throw error;
            subscribed = true;
        }
        if(subscribed)
            await api.put(subscriberRoute, {});

        // inform user of result
        if(subscribed)
            interaction.reply({content: 'You are now subscribed to the Riot match history tracker', ephemeral: true});
        else
            interaction.reply({content: 'You are now unsubscribed to the Riot match history tracker', ephemeral: true});
    }
    catch(error){
        logDebug(interaction.client, error.message);
        interaction.reply({content: 'Database error.', ephemeral: true});
    }
}

/**
 * Updates the rank information of a puuid for a given gametype through the api
 * @param {*} client 
 * @param {*} gametype 
 * @param {*} puuid 
 */
async function updateRank(client, gametype, puuid){
    try{
        let res = await axios.get(`${apiPaths[gametype]['rankByPuuid']}${puuid}`, riotHeaders(client, gametype));
        for(let queueData of res.data){
            if(!queueData['tier'])
                continue;
            try{
                await api.put(`/riot/${gametype}/${puuid}/${queueData['queueType']}/rank`, {
                    tier: queueData['tier'],
                    tierRank: queueData['rank'],
                    leaguePoints: queueData['leaguePoints']
                });
            }
            catch(error){
                logDebug(client, error.message);
            }
        }
    }
    catch(error){
        logDebug(client, error.message);
    }
}

/**
 * Request config with the Riot api key of a gametype in the header, so it never ends up in a url
 * @param {*} client 
 * @param {*} gametype 
 */
function riotHeaders(client, gametype){
    return {headers: {'X-Riot-Token': client.apiKeys[gametype]}};
}
