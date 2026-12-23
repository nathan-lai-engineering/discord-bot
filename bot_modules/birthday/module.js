const {log, logDebug} = require('../../utils/log.js');
const api = require('../../utils/api.js');

exports.load = (client) => {
    logDebug(client, 'Loading Birthday tracker module');
    const checkBirthday = async () => {

        // check every hour 
        let now = new Date();
        now.setTime(now.getTime() - (8*60*60*1000))

        let nextHour = new Date(now);
        nextHour.setUTCHours(now.getUTCHours() + 1, 0, 0, 0);
        let timeUntilNextHour = nextHour - now;
        
        setTimeout(checkBirthday, timeUntilNextHour);

        // this means the next interval is the next day
        if(now.getDate() != nextHour.getDate()){
            const sendBirthdayMessage = async () => {
                let guildChannels = await getGuildChannels(client);
                let birthdays = (await api.get('/discord/birthdays')).data;
                for(let guildId in guildChannels){
                    let guildChannel = guildChannels[guildId];
                    for(let discordId in birthdays){
                        // api months are 1-indexed
                        if(birthdays[discordId].month != nextHour.getMonth() + 1 || birthdays[discordId].date != nextHour.getDate())
                            continue;
                        // only announce members of this guild
                        if(!await guildChannel.guild.members.fetch(discordId).catch(() => null))
                            continue;
                        guildChannel.send(`:partying_face: @everyone Today is <@${discordId}>'s birthday! :partying_face:`);
                    }
                }
            }
            setTimeout(sendBirthdayMessage, timeUntilNextHour);
            //setTimeout(sendBirthdayMessage, 1);
        }
    }
    checkBirthday();
}



async function getGuildChannels(client){
    let guildChannels = {};
    let res = await api.get('/discord/channels');
    for(let {guildId, channelId} of res.data['birthdays'] ?? []){
        let channel = await client.channels.fetch(channelId).catch(error => logDebug(client, error));
        if(channel)
            guildChannels[guildId] = channel;
    }
    logDebug(client, '[BIRTHDAY] Notification channel IDs acquired');
    return guildChannels;
}