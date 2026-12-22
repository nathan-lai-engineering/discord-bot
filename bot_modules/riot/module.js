const {log, logDebug} = require('../../utils/log.js');
const Discord = require("discord.js");
const axios = require('axios');
const {roundToString, secondsToTime, topTraits, position, tftGametypes, leagueGametypes, leagueRoles, calculateLpChange, sleep, getRankedType, getRankedId, gamemodeImage, hasTftVictory} = require('./riotUtils.js');
const api = require('../../utils/api.js');
const API_PATHS = require('./riotApiPaths.json');

const INTERVAL = 10 * 60 * 1000; // interval to check match history in second
const ACTION_NAME = 'riot_poll';

/**
 * Load the Riot Games match history tracker into the bot
 * @param {*} client 
 * @param {*} apiKey 
 */
exports.load = (client) => {
    logDebug(client, 'Loading Riot Games module');

    const pollRiotData = async (checkedFrom) => {
        logDebug(client, '[RIOT] Beginning interval check on Riot Web API');

        // get all registered riot accounts
        var riotAccounts = await getRiotAccounts(client);
        var matches = {};

        // get match history of each tracked player
        for(let gametype in API_PATHS){
            let apiPath = API_PATHS[gametype]['matchHistory'];
            let apiKey = client.apiKeys[gametype];

            for(let discordId in riotAccounts){
                let riotAccount = riotAccounts[discordId];
                if(!riotAccount[gametype])
                    continue;
                try{
                    let apiString = `${apiPath}${riotAccount[gametype]['puuid']}/ids?startTime=${checkedFrom}&start=0&count=20&api_key=${apiKey}`;
                    let res = await axios({method: 'get', url: apiString});
                    await sleep(50); // 1 api call every 50 ms to stay under 20 api calls every 1000 ms limit
                    // record which tracked players are in each match
                    for(let matchId of res.data){
                        if(!(matchId in matches)){
                            matches[matchId] = {
                                gametype: gametype,
                                members: []
                            };
                        }
                        matches[matchId]['members'].push(discordId);
                    }
                }
                catch(error){
                    logDebug(client, error);
                }
            }
            logDebug(client, `[RIOT] Match history acquired for ${gametype}`);
        }

        let guildChannels;
        var subscribedMembers;
        if(Object.keys(matches).length > 0) {
            // get channel objects
            guildChannels = await getGuildChannels(client);

            // gets all members who want to be tracked
            subscribedMembers = await getSubscribedMembers(client, guildChannels);
        }
        else{
            logDebug(client, '[RIOT] No matches recently');
        }

        let sortedMatchIds = Object.keys(matches);
        sortedMatchIds.sort();
        for(let matchId of sortedMatchIds){
            let match = matches[matchId];
            let gametype = match['gametype'];
            let members = match['members'];
            
            let apiKey = client.apiKeys[gametype];
            let apiPath = API_PATHS[gametype]['matchInfo'];
            let apiString = `${apiPath}${matchId}?api_key=${apiKey}`

            try{
                let matchData = await axios({method: 'get', url: apiString});
                match['matchData'] = matchData.data;
            }
            catch(error){
                logDebug(client, error);
            }
            await sleep(50); // 1 api call every 50 ms to stay under 20 api calls every 1000 ms limit
            if(!match['matchData'])
                continue;
            
            for(let guildId in guildChannels){
                // get an object of all registered riot accounts in the match AND have tracking on for this guild mapped by PUUID
                let matchRiotAccounts = formatMatchMembers(riotAccounts, members, subscribedMembers[guildId], gametype);

                if(Object.keys(matchRiotAccounts).length > 0){
                    // builds lp string and manages all ranked info
                    let lpStrings = await manageLpStrings(client, match, matchRiotAccounts);

                    // send embed message based on gametype 
                    let embed = createEmbed(client, match, matchRiotAccounts, gametype, lpStrings);
                    // send the bad boy
                    guildChannels[guildId].send(embed).catch(console.error);
                }
            }
        }
    logDebug(client, "[RIOT] All matches historied ⸻  ✓");
    }

    const checkRiotData = async () => {
        setTimeout(checkRiotData, INTERVAL);
        let actionId;
        try{
            let checkedFrom = await getLastTimeChecked();
            actionId = (await api.post(`/logs/actions/${ACTION_NAME}`, {})).data.id;
            await pollRiotData(checkedFrom);
            await api.put(`/logs/actions/${ACTION_NAME}/${actionId}`, {status: 'success'});
        }
        catch(error){
            logDebug(client, error);
            if(actionId)
                await api.put(`/logs/actions/${ACTION_NAME}/${actionId}`, {status: 'failed', errorMessage: error.message}).catch(e => logDebug(client, e));
        }
    }
 
    setTimeout(checkRiotData, 10000);
}       

/**
 * Acquires Riot accounts from database and formats into object
 * {
 * discordId: {
 *      summonerName, 
 *      [gametype]: {puuid}
 * }}
 * @param {*} client 
 */
async function getRiotAccounts(client){
    let riotAccounts = {};
    let res = await api.get('/riot/accounts');
    for(let discordId in res.data){
        let {riotId, riotTag, puuids} = res.data[discordId];
        riotAccounts[discordId] = {summonerName: riotId + " #" + riotTag};
        for(let gametype in puuids){
            riotAccounts[discordId][gametype] = {puuid: puuids[gametype]};
        }
    }
    logDebug(client, '[RIOT] Riot accounts acquired');
    return riotAccounts;
}

/**
 * Gets guild channels with channel ids mapped by guild id
 * @param {*} client 
 * @returns 
 */
async function getGuildChannels(client){
    let guildChannels = {};
    let res = await api.get('/discord/channels');
    let botGuilds = await client.guilds.fetch();
    for(let {guildId, channelId} of res.data['riot_match_history'] ?? []){
        if(botGuilds.has(guildId)){
            let channel = await client.channels.fetch(channelId).catch(error => logDebug(client, error));
            if(channel)
                guildChannels[guildId] = channel;
        }
    }
    logDebug(client, '[RIOT] Notification channel IDs acquired');
    return guildChannels;
}

/**
 * Gets an object with lists of subscribed members mapped to guild id
 * @param {*} client 
 * @param {*} guildChannels 
 * @returns 
 */
async function getSubscribedMembers(client, guildChannels){
    let subscribedMembers = {};
    for(let guildId in guildChannels){
        let res = await api.get(`/discord/guilds/${guildId}/channels/riot_match_history/subscribers`);
        subscribedMembers[guildId] = res.data;
    }
    logDebug(client, '[RIOT] Subscribed discord members acquired');
    return subscribedMembers;
}

/**
 * Gets the subscribed riot accounts in a match in the following format
 * {puuid: {summonerName}}
 * @param {*} client 
 * @param {*} riotAccounts 
 * @param {*} matchMembers 
 * @param {*} subscribedMembers 
 * @param {*} gametype 
 */
function formatMatchMembers(riotAccounts, matchMembers, subscribedMembers, gametype){
    let matchRiotAccounts = {};
    for(let discordId in riotAccounts){
        if(matchMembers.includes(discordId) && subscribedMembers?.includes(discordId)){
            let puuid = riotAccounts[discordId][gametype]['puuid'];
            matchRiotAccounts[puuid] = {
                summonerName: riotAccounts[discordId]['summonerName'],
            }
        }
    }
    return matchRiotAccounts;
}

/**
 * Creates embed based on gametype
 * @param {*} client 
 * @param {*} match 
 * @param {*} matchRiotAccounts 
 * @param {*} gametype 
 * @returns 
 */
function createEmbed(client, match, matchRiotAccounts, gametype, lpString){
    // send embed message based on gametype 
    let embed = 'This is supposed to be an embed message';
    if(gametype == 'league'){
        embed = {embeds:[createLeagueEmbed(client, match, matchRiotAccounts, lpString)]};
    }
    else if(gametype == 'tft'){
        embed = {embeds:[createTftEmbed(client, match, matchRiotAccounts, lpString)]};
    }
    return embed;
}

/**
 * Creates embed with the following style
 * 
 * League of Legends - Blind
 * 10/13/2023 - 5:22 PM
 * 
 * Victory (Defeat, Surrender) in 23:23
 * 15 - 34
 * 
 * Top Soraka ~ Galusha
 * KDA: 15/20/53
 * Gold: 2345345 - Vision: 45 - CS: 342
 * Damage: 23423 - Heal: 2342 - Shield: 2342
 * 
 * @param {*} client 
 * @param {*} leagueMatch 
 * @param {*} memberNames 
 */
function createLeagueEmbed(client, leagueMatch, matchRiotAccounts, lpStrings){
    logDebug(client, '[RIOT] Creating embed for LoL match');
    
    // create a list of all tracked players in match
    let matchData = leagueMatch['matchData'];
    let participants = [];
    matchData['info']['participants'].forEach(participant => {
        if(participant['puuid'] in matchRiotAccounts){
            participants.push(participant);
        } 
    })

    // organize data for teams
    let result = 'Defeat';
    if(matchData['info']['gameDuration'] < 60 * 5){
        result = 'Remake';
    }
    else if(participants[0]['win']){
        result = 'Victory';
    }
    else if(participants[0]['gameEndedInEarlySurrender'] || participants[0]['gameEndedInSurrender']){
        result = 'Surrender';
    }

    // sort teams, [0] is participant's team, [1] is enemy team
    let teams = matchData['info']['teams'].sort((a,b) => {
        if(a['win'] == participants[0]['win'])
            return -1
        return 1;
    })

    // create embed
    let embed = new Discord.EmbedBuilder();
    embed.setTitle(`League of Legends - ${leagueGametypes(matchData['info']['queueId'])}`);
    embed.setThumbnail(gamemodeImage(matchData['info']['queueId'], leagueMatch['gametype'], (result == 'Victory')));

    embed.setDescription(`<t:${Math.floor(matchData['info']['gameStartTimestamp']/1000)}>`);

    embed.addFields({
        name: `${result} in ${secondsToTime(matchData['info']['gameDuration'])}`,
        value: `${teams[0]['objectives']['champion']['kills']} - ${teams[1]['objectives']['champion']['kills']}`
    });

    // create chunks for each player 
    participants.forEach(participant => {
        let summonerName = matchRiotAccounts[participant['puuid']]['summonerName'];
        embed.addFields(
            {name: ' ', value: '⸻⸻'}, //seperator 
            {name: `${summonerName} • ${leagueRoles(participant['teamPosition'])} ${participant['championName']}${lpStrings[participant['puuid']]}`, value: `KDA: ${participant['kills']}/${participant['deaths']}/${participant['assists']}`},
            {name: ` `, value: `Gold: ${participant['goldEarned']} • Vision: ${participant['visionScore']} • CS: ${participant['totalMinionsKilled'] + participant['neutralMinionsKilled']}`},
            {name: ` `, value: `Damage Dealt: ${participant['totalDamageDealtToChampions']} • Damage Taken: ${participant['totalDamageTaken']} • Heal/Shield: ${participant['totalDamageShieldedOnTeammates'] + participant['totalHealsOnTeammates'] + participant["totalHeal"]}`},
        );
    });
    embed.setFooter({text: `Match ID: ${matchData['metadata']['matchId']}`});

    return embed;
}

/**
 * Creates embed with the following style
 * 
 *   Teamfight Tactics
 *   10/13/2023 5:22 PM
 *
 *   4th • Blazeris • +43 LP PLATINUM IV
 *      Eliminated at 23:36 on round 4-3
 *      Comp: Ionia Invoker    
 *      Level: 6    Gold Left: 34   Damage dealt: 23  
 *   
 * @param {*} client 
 * @param {*} tftMatch 
 * @returns 
 */
function createTftEmbed(client, tftMatch, matchRiotAccounts, lpStrings){
    logDebug(client, '[RIOT] Creating embed for TFT match');
    
    // create a list of all tracked players in match and sort by placement
    let matchData = tftMatch['matchData'];
    let participants = [];
    matchData['info']['participants'].forEach(participant => {
        if(participant['puuid'] in matchRiotAccounts){
            participants.push(participant);
        } 
    });
    participants.sort((a, b) => a.placement - b.placement);

    // create embed
    let embed = new Discord.EmbedBuilder();
    embed.setTitle(`Teamfight Tactics - ${tftGametypes(matchData['info']['tft_game_type'], matchData['info']['queue_id'])}`);
    embed.setDescription(`<t:${Math.floor(matchData['info']['game_datetime']/1000)}>`);
    embed.setThumbnail(gamemodeImage(matchData['info']['queue_id'], tftMatch['gametype'], hasTftVictory(participants)));
    for(let participant of participants){
        let summonerName = matchRiotAccounts[participant['puuid']]['summonerName'];

        // divide placement by 2 to account for teams
        let placement = participant['placement'];
        if(matchData['info']['tft_game_type'] == 'pairs')
            placement = Math.ceil(placement / 2);

        embed.addFields(
            {name: ' ', value: '⸻⸻'},
            {name: `**${position(placement)}** • ${summonerName}${lpStrings[participant['puuid']]}`, value: `Eliminated at **${secondsToTime(participant['time_eliminated'])}** on round **${roundToString(participant['last_round'])}**`},
            {name: ' ', value: `Played **${topTraits(participant['traits'])}**`},
            {name: ' ', value: `Level: ${participant['level']} • Gold left: ${participant['gold_left']} • Damage dealt: ${participant['total_damage_to_players']}`},
        );
    }
    embed.setFooter({text: `Match ID: ${matchData['metadata']['match_id']}`});
    return embed;
}

/**
 * Updates the rank info in the database
 * @param {*} client 
 * @param {*} gametype 
 * @param {*} puuid 
 * @param {*} currentRank LeagueEntryDTO
 */
async function updateRank(client, gametype, puuid, currentRank){
    try{
        await api.put(`/riot/${gametype}/${puuid}/${currentRank['queueType']}/rank`, {
            tier: currentRank['tier'],
            tierRank: currentRank['rank'],
            leaguePoints: currentRank['leaguePoints']
        });
    }
    catch(error){
        logDebug(client, error);
    }
}

/**
 * Returns the LeagueEntryDTO from Riot Web API
 * @param {*} client 
 * @param {*} puuid 
 * @param {*} gametype 
 * @param {*} queueId 
 * @returns 
 */
async function getCurrentRank(client, puuid, gametype, queueId){
    logDebug(client, '[RIOT] Acquiring current rank from Riot WEB API');
    try{
        let apiString = `${API_PATHS[gametype]['rankByPuuid']}${puuid}?api_key=${client.apiKeys[gametype]}`
        let res = await axios({method:'get', url: apiString});
        sleep(50);
        let rankQueue = res.data.find((queue) => getRankedId(queue['queueType']) == queueId);
        if(rankQueue != undefined){
            return rankQueue;
        }
    }
    catch(error){
        logDebug(client, error);
    }
    return null;
}

/**
 * Returns the last saved rank {tier, tierRank, leaguePoints} of a queue from the database
 * @param {*} client 
 * @param {*} gametype 
 * @param {*} puuid 
 * @param {*} queue 
 */
async function getLastRank(client, gametype, puuid, queue){
    logDebug(client, '[RIOT] Acquiring last rank from database');
    try{
        let res = await api.get(`/riot/${gametype}/${puuid}`);
        return res.data.ranks[queue] ?? null;
    }
    catch(error){
        logDebug(client, error);
    }
    return null;
}

/**
 * Acquires all ranked info, updates ranked info to database then returns an lp string for the embed
 * @param {*} client 
 * @param {*} match 
 * @param {*} gametype 
 * @param {*} riotAccount 
 * @returns 
 */
async function manageLpStrings(client, match, matchRiotAccounts){
    logDebug(client, '[RIOT] Managing Ranked information');
    let lpStrings = {};
    let matchData = match['matchData'];
    let gametype = match['gametype']
    let queueId = 0;
    if(gametype == 'league'){
        queueId = matchData['info']['queueId'];
    }
    else if(gametype == 'tft'){
        queueId = matchData['info']['queue_id'];
    }
    for(let puuid in matchRiotAccounts){
        lpStrings[puuid] = "";
        if([420, 440, 1100, 1160].includes(queueId)){
            // gets LeagueEntryDTO
            let currentRank = await getCurrentRank(client, puuid, gametype, queueId);
            if(currentRank != null){
                let lastRank = await getLastRank(client, gametype, puuid, getRankedType(queueId));
                await updateRank(client, gametype, puuid, currentRank);
                let rankString = `${currentRank['tier'].slice(0,1).toUpperCase() + currentRank['tier'].slice(1).toLowerCase()} ${currentRank['rank']} ${currentRank['leaguePoints']} LP`
                if(lastRank != null){
                    let lpChange = calculateLpChange(lastRank['tier'], lastRank['tierRank'], lastRank['leaguePoints'], currentRank['tier'], currentRank['rank'], currentRank['leaguePoints']);
                    
                    lpStrings[puuid] = ` • ${lpChange} ${rankString}`;
                }
                else {
                    lpStrings[puuid] = ` • ${rankString}`;
                }
            }
        }
    }
    return lpStrings;
}

/**
 * Gets the unix time the last successful poll started, so no match is skipped after a failure or restart
 * Defaults to one interval ago if there has never been a successful poll
 * @returns 
 */
async function getLastTimeChecked(){
    try{
        let res = await api.get(`/logs/actions/${ACTION_NAME}`);
        return Math.floor(new Date(res.data.startedAt).getTime() / 1000);
    }
    catch(error){
        if(error.cause?.response?.status == 404)
            return Math.floor((Date.now() - INTERVAL) / 1000);
        throw error;
    }
}
