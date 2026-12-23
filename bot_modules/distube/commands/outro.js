const { SlashCommandBuilder } = require('discord.js');
const {logDebug} = require('../../../utils/log');
const api = require('../../../utils/api');



let maxDuration = 7;

module.exports = {
	data: new SlashCommandBuilder()
		.setName('outro')
		.setDescription('gg gn')
        .addSubcommand(subcommand =>
            subcommand
                .setName('play')
                .setDescription('play it'))
        .addSubcommand(subcommand =>
            subcommand
                .setName('set')
                .setDescription('sets your outro')
                .addStringOption(option =>
                    option
                        .setName('url')
                        .setDescription('youtube url')
                        .setRequired(true))

                .addNumberOption(option => 
                    option
                        .setName('start')
                        .setDescription('integer, the seconds when you want to start video from')
                        .setRequired(true))
                .addNumberOption(option => 
                    option
                        .setName('duration')
                        .setDescription(`decimal, the seconds you want music to last, max of ${maxDuration}`)
                        .setRequired(true)))
        .addSubcommand(subcommand =>
            subcommand
                .setName('toggle')
                .setDescription('toggles your outro')),
	async execute(interaction) {
        switch(interaction.options.getSubcommand()){
            /**
             * Play the outro
             */
            case 'play':
                if(!interaction.member.voice.channel){
                    if(interaction.client.debugMode)
                        logDebug(interaction.client, 'User not in a voice channel!');
                    interaction.reply({content:'Should you not be in a voice channel', ephemeral: true});
                    return;
                }

                let outroPlayed = await this.playOutro(interaction.client, interaction.member, interaction.guild, interaction.member.voice.channel);
                outroPlayed ? interaction.reply({content:'Your outro is playing, gg gn', ephemeral: true}) : interaction.reply({content:'Your outro is off or you do not have one set up', ephemeral: true});
                break;

            /**
             * Sets the outro
             * @param url
             * @param start
             * @param duration
             */
            case 'set':
                let url = interaction.options.getString('url');
                let start = interaction.options.getNumber('start');
                if(start < 0){
                    logDebug(interaction.client, interaction.member + ' failed /outro set parameters');
                    interaction.reply({content: 'Start is atleast 0 seconds...', ephemeral: true});
                    return;
                }


                let duration = interaction.options.getNumber('duration');
                if(duration <= 0 || duration > maxDuration){
                    logDebug(interaction.client, interaction.member + ' failed /outro set parameters');
                    interaction.reply({content: `Duration is atleast 0 seconds and at most ${maxDuration} seconds, try again.`, ephemeral: true});
                    return;
                }

                if(url.length > 128){
                    interaction.reply({content: 'That url is too long, max of 128 characters.', ephemeral: true});
                    return;
                }

                try{
                    await api.put(`/discord/accounts/${interaction.member.id}/outro`, {
                        url: url,
                        startTime: Math.round(start),
                        duration: Math.ceil(duration)
                    });
                }
                catch(error){
                    logDebug(interaction.client, error);
                    interaction.reply({content: 'Failed to save.', ephemeral: true});
                    return;
                }

                interaction.reply({content:'Successfully saved.', ephemeral: true});
                break;

            case 'toggle':
                await outroToggle(interaction.client, interaction);
                break;


            default:
                interaction.reply('this should never happen');
        }
	},

    /**
     * Plays the outro if it is toggled and there is no current song playing
     * @param {*} client 
     * @param {*} member 
     * @param {*} guild 
     * @param {*} channel 
     */
    async playOutro(client, member, guild, channel){
        const distube = client.distube;
        let outro;
        try{
            outro = (await api.get(`/discord/accounts/${member.id}/outro`)).data;
        }
        catch(error){
            if(error.cause?.response?.status != 404)
                logDebug(client, error);
            return false;
        }

        let currentQueue = distube.queues.get(guild);
        if(currentQueue != null && currentQueue.playing){
            return false;
        }
        playSongPriority(outro.url, channel, client, outro.startTime);
        delayedSkipGradual(outro.duration, client, guild);
        return true;
    }
};

/**
 * Plays a song at a certain point, skipping the queue
 * @param {*} url 
 * @param {*} channel 
 * @param {*} client 
 * @param {*} start
 */
function playSongPriority(url, channel, client, start){
    client.distube.eventFunctionsQueue['playSong'].push(
        function(){
            logDebug(client, 'Seeking to ' + start + 's');
            client.distube.seek(channel.guild, start);
            return true; //continue to next in queue
        }
    );
    client.distube.play(channel, url, {
        position: 1
    });
};

/**
 * After a duration, lowers the volume gradually until silence
 * @param {*} duration
 * @param {*} client 
 * @param {*} guild 
 */
function delayedSkipGradual(duration, client, guild){
    logDebug(client, 'Queueing delayed skip');
    client.distube.eventFunctionsQueue['playSong'].push(
        function(){
            setTimeout(()=>{
                logDebug(client, 'Executing delayedSkipGradual');

                let volume = 50;
                let interval = (duration + 4) / 200; // the gradual lower volume will be little more than 1/4 of total duration
                delayedSkipGradualHelper(client, guild, interval, volume);
            }, 
                duration * 1000);
            return false; // end of list of actions
        }
    );
}

/**
 * Recursive helper function to lower volume
 * @param {*} client 
 * @param {*} guild 
 * @param {*} interval 
 * @param {*} volume 
 */
function delayedSkipGradualHelper(client, guild, interval, volume){
    if(volume > 0){
        setTimeout(() => {
            if(client.distube.getQueue(guild.id) != undefined){
                client.distube.setVolume(guild, volume);
                delayedSkipGradualHelper(client, guild, interval, volume - 1)
            }
        },
            interval * 1000);
    }
    else {
        const currentQueue = client.distube.queues.get(guild);
        if(currentQueue != undefined){
            client.distube.stop(guild);
        }
        else{
            logDebug(client, 'Error on delayedSkipGradual, no queue');
        }
    }
}

/**
 * Toggles the outro by soft deleting or restoring it with a put without a url, the saved outro is kept while off
 * @param {*} client 
 * @param {*} interaction 
 */
async function outroToggle(client, interaction){
    const outroRoute = `/discord/accounts/${interaction.member.id}/outro`;
    try{
        await api.delete(outroRoute);
        return interaction.reply({content: 'Outro toggled off', ephemeral: true});
    }
    catch(error){
        // 404 means there is no active outro, so try to turn a deleted one back on
        if(error.cause?.response?.status != 404){
            interaction.reply({content: 'Toggle failed', ephemeral: true});
            return logDebug(client, error);
        }
    }

    try{
        await api.put(outroRoute, {});
        interaction.reply({content: 'Outro toggled on', ephemeral: true});
    }
    catch(error){
        if(error.cause?.response?.status == 404)
            return interaction.reply({content: 'You do not have an outro, use /outro set', ephemeral: true});
        interaction.reply({content: 'Toggle failed', ephemeral: true});
        logDebug(client, error);
    }
}
