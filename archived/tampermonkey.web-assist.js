// ==UserScript==
// @name         web-assist
// @namespace    http://tampermonkey.net/
// @version      0.4.1
// @description  通用 Web Agent：阅读并操作当前页面（DOM 快照 + 编号操作），支持自定义 tools + JS 实现动态扩展
// @author       You
// @match        *://*/*
// @match        file:///*
// @icon         data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAjWklEQVR4nO2dC5SlVXXnz1cgLSACvjJAHJu11GSWr25FRYfEBpeMr9DNJJMMk4w2o0FgUJooPiKPhjFxjbrGxgcokEBixjGDPBrRkThAm5jMLI3SiDrqrFkUGYEgIDSNvLu++e99/3vXPufc+k5V11e61ix/fW7tvf973332d+vUrapbRdGlnzGv3PzAml2P73pVl2YOSKlfl/qE1a9JqTsAaQkUaHhLgmv0/TQRt4D2wKoImtYINBnQPG8UodCaxXvQTOhncc24gT5tw5vZNJNu2r7lGdvTz5AVPwCHb35odTe3a32awzsb7/C5lA5IRvaAAMb+gAnBNVoPuKA9sCqCpjUCTQY0zxtFKLRm8R40GdSKmvu61G9LXbctzTxh6/YtB86mFWTFDsDhZz3w5q7vN+CaNvDCYOgIwVUYD9aA1gMuaA+siqBpjUCTAc3zRhEKrVm8B00GtXZNf1U30121/WPP+DMEo9PhNhrrNvcHPDz3wKl4ZDai9eok6EWIoSMEV2E8WANaD7igPbAqgqY1Ak0GNM8bRSi0ZvEeNBnUWjWeB13Xz/Z9d+nMnnudh2eF+yCNwmgH4BVnyTt+bnNvn8sFzh8vJLoK48Ea0HrABe2BVRE0rRFoMqB53ihCoTWL96DJoNaq8bwxH96H07D52594xnnwl82yD8Dhm3euS7v6S9BqdYr0uIHsQoKrMB6sAa0HXNAeWBVB0xqBJgOa540iFFqzeA+aDGqtGs8bRaj0/faZmf607Z84aFtaBrt9AOTp/pH+gbP7ubQJYU6PG8guJLgK48Ea0HrABe2BVRE0rRFoMqB53ihCoTWL96DJoNaq8bxRhEKco+vSlm9/8p+cBne32K0DIN/K9XP9JZhjDcIczpZdSHAVxoM1oMcGFYWkPbAqgqY1Ak0GNM8bRSi0ZvEeNBnUWjWeN4pQmDZH16ftM6v6Y7dvOWg2LZElH4Aj8JS/a66/El+QHIAwh7NlFxJchfFgDZh2oWWd9sCqCJrWCDQZ0DxvFKHQmsV70GRQa9V43ihCYWgOPBPcN5Nmjtx+/tJeR1jSAcBH/sY5fOTbphnUevxzgqswHqwBQxdqaA+siqBpjUCTAc3zRhEKrVm8B00GtVaN540iFBY7B54Njr/5UwddmhbJog/AL975JEjegyaDWqvG80YRCkudA+/URR8C1Lb5xTufBMl70GRQa9V43ihCYXfnwDt2UYcAdcO8YvNPN/Rzc1eWGyjUfAghuArjwRrQulBBe2BVBE1rBJoMaJ43ilBozeI9aDKotWo8bxShsNw59txjj7WtrwkGDwA+8tfgnX/DL77gw414D5oMaq0azxtFKIwxR0pz9+3Zzazd/qmFvztY8ADI9/kPz+28MfXd6lTS4wZ8CCG4CuPBGtC6UEF7YFUETWsEmgxonjeKUGjN4j1oMqi1ajxvFKEw6hyp3/7dTx+yFs5UFjwAh599/yVprtuYSth3fgMQXIXxYA1oXaigPbAqgqY1Ak0GNM8bRSi0ZvEeNBnUWjWeN4pQGHUOAS6+RTzvO58+eBOiiqkH4BWb79/Q7+quhJuDZkK5QQbjwRrQulBBe2BVBE1rBJoMaJ43ilBozeI9aDKotWo8bxShMOocQnDxE8Ujv/Opg7alguoA6FP/Ljz1p251ivS4gYU2UBgP1oDWhQraA6siaFoj0GRA87xRhEJrFu9Bk0GtVeN5owiFUecQgjsBnwourD8VVAfg8LN2bsadz4Y7T48bGNyA8WANaF2ooD2wKoKmNQJNBjTPG0UotGbxHjQZ1Fo1njeKUBh1DiG4huzRdd1p373w4C0InewA6G/v7HrsRpQegHACmw1uwHiwBsgQFYWkPbAqgqY1Ak0GNM8bRSi0ZvEeNBnUWjWeN4pQGHUOIbiG7dGl/r4n7LvvofH3CbID8Iqzdm5B7alwJ0zuB0NHCK7CeLAG2BAZhaQ9sCqCpjUCTQY0zxtFKLRm8R40GdRaNZ43ilAYdQ4huEa1R5fO+d6Fh2xOxA+AfO5/ZNfOW/yjv8cNDG7AeLAGVEMIhaQ9sCqCpjUCTQY0zxtFKLRm8R40GdRaNZ43ilAYdQ4huMbUPVKa/d5FhxwKq3S4Kdnn/h43MLgB48EaMHWIQtIeWBVB0xqBJgOa540iFFqzeA+aDGqtGs8bRSiMOocQXGNoj67rj//uRb98aQLzB+DM+29BuNqKBjdgPFgDhoYwtAdWRdC0RqDJgOZ5owiF1izegyaDWqvG80YRCqPOIQTXaO0Btn7v4kM2wE4OgLzkO7erx6t+CMDgBowHa8AihkAIAasiaFoj0GRA87xRhEJrFu9Bk0GtVeN5owiFUecQgmu09hCkx6o99zhUXiLWA6Bf/M1NvviTpBNchfFgDVjsELIqgqY1Ak0GNM8bRSi0ZvEeNBnUWjWeN4pQGHUOIbhGaw9Be2ClLp32vy7+5S2TA3DGTnzrl9Zo0giuwniwBixpiJKgaY1AkwHN80YRCq1ZvAdNBrVWjeeNIhRGnUMIrtHaQ9AeWAK+DsCngWdu6OR7//T447do0giuwniwBix1iIygaY1AkwHN80YRCq1ZvAdNBrVWjeeNIhRGnUMIrtHaQ9AeWIa8JvC9P3nmgd3hZz6wse/nLoE2occtwlgbGME1dmcIJ2haI9BkQPO8UYRCaxbvQZNBrVXjeaMIhVHnEIJrtPYQtAdWycxMWtsdfsaOzfje/2zEdRFjbWAE11jOEFHTGoEmA5rnjSIUWrN4D5oMaq0azxtFKIw6hxBco7WHoD2wKqDNpHQ8DsD92+C/KuFNBuMe/5zgGssd4uADZ9KvP+8Jab+9EQvQplHJhbDzobm07TuPptt/MocoEOp0DoEmg1qr5qCndOnIF67CvHj4FmLaYxKQ7M4H59INNz2SbrtnF6KAJIHPIQTXWO7jLiB/TvfyM3fcgp/7r06R+QK8JcE1ljvEGw/bK5392/sgGI/N/+WBdPU3HoEHsIehcwg0GdRaNce8fFU69/eejGA8zvjzHWnr/3gIHsAegs8hBNdY7uMuaD6lr3Yvf//96jmMWDAhuMZyh5CP/K3vG/fBNN74gXvT7ffMwZugcwg0GdRaNfKR/9/OeRqC8XntGXel2+6ePBP4HEJwjeU+7oLmJxQHgF4okKBijCGOO2JV+oNj7Hl/XD5y1U/TZ7/6MDzZjhvSZFBr1Uj+99btnU7/zf0gjM+HLrs/fea6B7ELNjOCa4zxuGve6PvZ+QMweQtDRwiuMcYQwu+/ZlU64TUrewB0DoEmg1qrxvIreQAuuOaB9MlrdsIjky0zxnjcNW/QnRwABu4IwTXGGEKQmhNe80TcVuYAvPE/3Jtu+8nkKRVb1VCTORSaDGieBwc/ZWbFPgWcj3f++TgEyvyWzhiPu+aN4HYv/0McALBQgTHGEILWgJU6APJF4NavT57+uVUONZvDTAY0zxsI1x/+xNG/CBT8AGCPkjEed80bwRX0AAwVCGMMIWiNAHPC0QsfgG/+n8dwexxezdRZwM6H+rTt5kdH/8hXQnjwU2fSUfg28El766voOaGu5KXP2Ssd9ty94NXoAfgCDkDB1GstJJ0Vq4Ka5o3gKoi7l/3hDhgy7zljDCFojUAzdAAu/KuH0qev5bdGgdYs5R4Z1Fo1njeKUNidOU5+45PSSW94EryaaQegtYeg+2BVUNO8EVyF8fwBmLzNGGMIQWsEGmGpB6A1y7Q9HGqtGs8bRSjs7hxLOQCtPQTdB6uCmuaN4CqMpWZyAChExhhC0BqBxljKAWjNstAeCrVWjeeNIhSWM8fJeOefhEMwjXgAWnsIug9WBTXNG8FVGFtN97L34QAUjDGEoDUCTUS/CDy6fQBaswztYVqrxvNGEQrLnUOfAXCbhh2A1h6C7oNVQU3zRnAVxrGmOgBjDCFojUCTAU2fARoHoDVLaw+hVeN5owiFMeY46Y374hBMfx1BDsAnrw6vAxi8r6H7YFVQ07wRXIVxWZMdgNaFCtoAqyJoWiPQZECT/Nvwzh86AJ/68oPwCnBfQ3ooNBnUWjWeN4pQaD0m3oMmg5rUyDPAggfgCzgAuGXwvob0kFVBTfNGcBXG02r8ALQuVNAGWBVB0xqBJgOa5YcOwKevfRC3yacAZ3I3xXqYyaDWqvG8UYRC6zHxHjQZ1KxmSQdgchdHe2BVUNO8EVyF8UI1egAA3IJC0gZYFUHTGoEmA5rnwZIOwPzd4DKgyaDWqvG8UYRC6zHxHjQZ1LwGLPoAzN9F0R5YFdQ0bwRXYTxU0730vfcVEigUbYBVETStEWgyoHmeLPoAhLt5D5oMaq0azxtFKIz9zhf35N9YxAFAXUR7YFVQ07wRXIXxYA2oD0AeIYSAVRE0rRFoMqB53kD4tn+xiAOAOsN70GRQa9V43ihCYSXe+ULzABRfBGoPrApqmjeCqzAerAFyrfkBmPcUbYBVETStEWgyoHneYNg8AF/GASDegyaDWqvG80YRCvKAVATJe9BkUPMaIbhLOQDaA6uCmuaN4CqMB2uAXev8AZi8dbQBVkXQtEagyYDmeSOEiz0A3oMmg1qrxvNGEQr2gGQEyXvQZFDzGiG4wmIPgPbAqqCmeSO4CuPBGhCvdXIA5mNFBayKoGmNQJMBzfNGEf6bX1+V3rl+X3g18hO9q7/+CO7CO9FkUGvVeN4oQiE+IE6QvAdNBjWvEYJr/Nuj9knv+Z394dW8/5J701V/h9c98E9WBTXNG8FVGA/WgPJau5e+BwcgoA2wKoKmNQJNBjTPG0UoHHRgl64540B4OfLLncd9ZMeK/1TPKB8QJUjegyaDmtcIwTVkj0Oeukf6qw/+EqIc+eXQ3zz3rvSje/DTzyn3NW1wD8aDNUDmKMkOgDbAqgia1gg0GdA8bxShYIMc89JVafNx+cuj8tG/Uj/PP3j/u9K6Z38rHfbM78O/O/3KM25FIqUf3PlP0+33Pz39/T/8arrhf69Nt+94OlS5C+4k0GRQ8xohuIZdq7DhlXunP9qYH3r56L/y7/Ci13zZPNQG92A8WAPiHA4kPwDaAKsiaFoj0GRA87xRhEI5iPymzbrnT35OvlI/zz/4yXelt73yqnTM8/8GUZurb/61dMHfrsdBeJo0q6GW7RNco7xW4ZCn7JFevfaJ8FK67saHf24f+VanB0AbYFUETWsEmgxonjeKUBgaRPAeNBnUWjWeJ0c++5vpnNdelPZ7Ij7KlsD9D++Tzv7SW9P1P3wxogDbZ/sE12hdq6A9sCqoad4IrsJ4sAa05ugOe8+9WQ8naF5AkwHN80YRCq1BvAdNBrVWjefJMc/7m3TO6y6Ct/uc9cW3pq03HwEPsH22T3CN1rUK2gOrgprmjeAqjAdrwGLm6A57Nw5ASVB8E5oMaJ43ilBoDeI9aDKotWo8T+Qj/z9tOA/e8jntinek638weSbI9gmu0bpWQXtgVVDTvBFchfFgDVjsHPUBCJEUKDQZ0DxvFKHQGsR70GRQa9V4nsjn/M+96cwlP+0vhHw6+J0/PTfdtuOpiEi+pdK6VkFnxaqgpnkjuArjwRqwlDnyAzDvwWVAkwHN80YRCq1BvAdNBrVWjecNhOe+7sL0G8//GoLxuPrmf57OuOat8AD2KGldq6CzYlVQ07wRXIXxYA1Y6hzzB2DyVtECgSYDmueNIhRag3gPmgxqrRrPGwjlW70vnvBOBOPzuvM/nG67D98ZFLSuVdBZsSqoad4IrsJ4sAbszhyTAxAED2gyoHneKEKhNYj3oMmg1qrxvMHwd19ybXrXUf8Z3vh86CvHpb/4xtHw5mldq6CzYlVQ07wRXIXxYA3Y3Tm6w07HASBaINBkQPO8UYRCaxDvQZNBrVXjeSOEHz12i77YsxLc8MO16dTPvwPehNa1CjorVgU1zRvBVRgP1oDlzOEHQAsEmgxonjeKUGgN4j1oMqi1ajxvFOHn3nymv8I3Nt/HK4a//SfnwMO2jWsVdFasCmqaN4KrMB6sAcudQw+AFgg0GdA8bxSh0BrEe9BkUGvVeN4oQuHG09+EtyvHC//4kua1Cj3+yaqgpnkjuArjwRowxhzdS07/ycSdvM2Bpg0iRSi0BvEeNBnUWjWeN4pQkDm2v/vN8FaOF/zRn+JtQY9bQGfFqqCmeSO4CuPBGiDXWlFI2gOrImiTAxAEB1qVKEKhNYj3oMmg1qrxvFGEgs3xlxvlU8A/wBufH9z5zPRbF08+BTiTbR2dFauCmuaN4CqMB2uAXWtGIWkPrIqgSU33knfhAJRAkWRGEQqtQbwHTQa1Vo3njSIU4hwfPfa8dORzvgVvfK6XLwIvezs8Mr+torNiVVDTvBFchfFgDYjX6hSS9sCqCJrWgPoAILKkU4RCaxDvQZNBrVXjeaMIhXKO3z3s2nT6UZ+FNz4f+sq/Tp/5+tHwQL4tQghYFdQ0bwRXYTxYA8prVQpJe2BVBE1rBJj8AMDzpFGEQmsQ70GTQa1V43mjCIVpc8jLwF868V3wxue1n/gQXg5+GjZGENBZsSqoad4IrsJ4sAZMu9ayTntgVQRNawSa+QOAt540ilBoDeI9aDKotWo8bxShMDTHua+/KB3zgq/BG4+t38ZLwV94i+9h6KxYFdQ0bwRXYTxYA4au1dAeWBVB0xqBRpgcAAj6JlKEQmsQ70GTQa1V43mjCIXWHAfh5eD/evxZab9V4/wwaOfDe6d/hS/+ypeBdVasCmqaN4KrMB6sAa1rFbQHVkXQtEagMbqXvPMn2KJQi1BoDeI9aDKotWo8bxShsNg5jsIXgh/9lx+Dt3xO/fwp6frvvxjePLoPVgU1zRvBVRgP1oDWtQraA6siaFoj0ES6F7/znlzOI6U1yNAGprVqPG8UobDUOdbj08C5b7gY3u5zxhf+Xdp60xHw5tF9sCqoad4IrsJ4sAa0rlXQHlgVQdMagSYDWn4A5j2nNUhrA6FV43mjCIXdneOo535LD8FSPx3I0/4Z17zl/9uPfNEkP38AJm8zWoNIA4Umg1qrRv4Cp/ztXeGGbz+S/YVPY7lzyG8An/RrV+ILw7+F0Ea+4Lvgr9evyOf8g582k169dvIfxFz3rYf8L4QarWsVdB+siqBpjUCTAc3ykwMw8TNag/idaDKotWqm/e3ds/7i/rT1f/LXwsGYcxyCgyAvEr30Wfy18F/6v1Anr/DJt3d/f+uv6K9+ic+7ONoDq4Ka5o3gKow3HLF3+uBbngpvnvddfE+68muTZ6fWtQq6D1ZF0LRGoMmA5nnQvfgPcAAKWoN4A5oMaq0a+chf6A8vvu7su/WZYNQ5hOAarT0E7YFVQU3zRnAVxvKRf92HD4ZX8+p33Z5+dNfj8Ap4X0P3waoImtYINBnQPE+qA9B6QLwBTQa1Vo3kh/706ocv35k+c/3koyID9zWkh0KTQc1rhOAarWsVtAdWBTXNG8FVGEvNm49+UnrfcQciqvnjz96b/uzanfACvK8hPWRVBE1rBJoMaJ43EGYHoPWAeAOaDGqtGsuf9Pp904mvm/7fBl7wpQfSBV/8KbzA5G6K9TCTQc1rhOAarWsVtAdWBTXNG8FVGFvNKRuenE5ZP/2/DfzEVTvSx6/cAY9M7uJoD6yKoGmNQJMBzfMGQz8ArQfEG9BkUGvVeB4s6QDM3w0uA5oMal4jBNdoXaugPbAqqGneCK7CONacsh4HYMMiDsD8XRTtgVURNK0RaDKged4IoR4AALcgSN6AJoNaq8bz5CS880/EIZhGdgDC3bwHTQY1rxGCa7SuVdAeWBXUNG8EV2Fc1ugzQOsAoC6iPbAqgqY1Ak0GNM8bRditPe3uQgJB8QY0GdRaNZ43EOozAG7T8AOAOsN70GRQ8xohuMbP650vNA/AFTgAAe2BVRE0rRFoMqB53ihCoT4AIfIGNBnUWjWeNxg2D8A1OADEe9BkUPMaIbjGz/OdLwweAHz06zMA0R5YFUHTGoEmA5rnjSIU5DHJD8C8B5cBTQa1Vo3njRAOHoAv4gDIMwDwHjQZ1LxGCK4hF1pRSNoDq4Ka5o3gKoyHahZ7ALQHVkXQtEagyYDmeaMIBXtM5g/A5K3iDWgyqLVqPG8U4WIOgPegyaDmNUJwDbvQjELSHlgV1DRvBFdhPFgDFnMAtAdWRdC0RqDJgOZ5owiF+JhMDsB8DJcBTQa1Vo3njSIUTnz9PjgE+R+HMOQAnI+bMuW+pmX7BNeIF+oUkvbAqqCmeSO4CuPBGiBzvP3Y/QcPwMeuvA+FCEqC5vvQZEDzvFGEgswS6dZuwgEg3oAmg1qrxvNGEQoyxElv2Ld9AKbc17Rsn+AaskdFIWkPrApqmjeCqzAerAE2x9AB+Dje+eUXgcrkrorvQ5MBzfNGEQo2S8QPgDegyaDWqvG8UYSCDdE8APK/UCmZ3BWGjhBcw/bIKCTtgVVBTfNGcBXGgzUgzrHkAzB/V7gMaDKged4oQiHO4kDSA+ANaDKotWo8bxShEIdY8gHgXbN9gmvEPZxC0h5YFdQ0bwRXYTxYA8o5lnQAwl19H5oMaJ43ilAoZ1EodWs23TVxJ29zqPkmNBnQPG8UoVAOsaQDwLtm+wTXKPdQCkl7YFVQ07wRXIXxYA2YNsfb8c4/BYdgGtkBCHf1fWgyoHneKEJh2iyxbnIAguBQ8yRNBjTPG0UoTBtCvgtY6H+h8o0fPqq3nNAjuMb9D86l67c/nP+/eIs6nRWrgprmjeAqjOWnevLz/CfvM4OoZsqlKi/71VXp5f9s8sehSvwAhPv6LDQZ0DxvFKEw7XGPddKjW3MqDkAJFSlQaDKged4oQmGhIfQZYIEDsBzef+nkjy7KHhGdFauCmuaN4CqMp/08fwz0AFyOA0B8FpoMaJ43ilBY6HE3rEd9ABhZgZkMaJ43ilAYGmKlDoBw9HvvzJ4JdFasCmqaN4KrMJaP/IV+nr9cPn4FDoA8AwCfhSYDmueNIhSGHnfBe8DkB4BeLKiA5nmjCIXWECt5AP7jX+5If/7fwyuJWBXUNG8EV2EsNUM/z18udgBkH4UmA5rnjSIUWo+796CRrwFmETwLN6XHP4UmA5rnjSIUFjOE/O3cd/9W/utgY2EHQPaRVUFN80ZwFcZWs5IH4L0X3p0u/2t+0TvZLgeazeEUobCYx12hAbfKAdiW5tKrEEDv8RbQZEDzvFGEwmKHkL+Y+eUPPB3e+MingLH/Aqf8rd/rPjL+pwD5W8HHvJ+/Eja/3TzQ4hxKEQqLfdzNTOi/2q15Bw5ASq+aXkCged4oQmGpQ6x/xd7pA2+a/q3R7rKSf3v32CP2SR9867hfBL4HH/1XyEc/98iAls0hFKGw1Md9nskB2IyCsxEhxq0EGvJwAkUo7O4Q8pF11ItWpf32nkGqSJYMpOUj6Wfxt3cPedoe6dUvnvJtYFGX9YhQlnm/8s0Hf04f+RO6vj8HnwJ+vLGfS5dMKxCtx7+MIhSWM4RpXiME12jtIWgPrApqmjeCqzAerAFjzCFojUCTAc3zRhEKrVm8B00GtJkuHS8HYE2/K90IKQcF3sAoQmG5QwheIwTXaO0haA+sCmqaN4KrMB6sAWPMIWiNQJMBzfNGEQqtWbwHTQa1vttjbQeb1rz9x/I34/eHOwGBNzCKUBhlCPxzgmu09hC0B1YFNc0bwVUYD9aAMeYQtEagyYDmeaMIhdYs3oMmgxpqdsx+/jkH8ADceRVeFFwPVzJYeBMpQmGkIfCWBNdo7SFoD6wKapo3gqswHqwBY8whaI1AkwHN80YRCq1ZvAdNBjXWbMUB2MADcNcmiB8VHRZKoAiFEYeYEFyjtYegPbAqqGneCK7CeLAGjDGHoDUCTQY0zxtFKLRm8R40GdS8JqXTcAC2TA7ApntX948/dktITihCYeQhJKho7SFoD6wKapo3gqswHqwBY8whaI1AkwHN80YRCq1ZvAdNBrWs5gl7Hjr7uUNn9QAIL8SnASQmnwYEKSoYdQghuEZrD0F7YFVQ07wRXIXxYA0YYw5BawSaDGieN4pQaM3iPWgyqGU13eTpHx5cgi8EN871/SVwJ0UFow4hBNdo7SFoD6wKapo3gqswHqwBY8whaI1AkwHN80YRCq1ZvAdNBrWqZqY7fvayZ1+aQIeb86JT7pT/gdD+cDNGHUIIrtHaQ9AeWBXUNG8EV2E8WAPGmEPQGoEmA5rnjSIUWrN4D5oMalNqbp29/DmrE8kOwAtPuXMzCs+G64w6hBBco7WHoD2wKqhp3giuwniwBowxh6A1Ak0GNM8bRSi0ZvEeNBnUptZ06Rw8/W9OpMPNwReDB/SPPTqLen0WGHUIIbhGaw9Be2BVUNO8EVyF8WANGGMOQWsEmgxonjeKUGjN4j1oMqgtULMj7bfn6tlLD70PvpIdAMGeBfoxhxCCa7T2ELQHVgU1zRvBVRgP1oAx5hC0RqDJgOZ5owiF1izegyaD2oI13eRbP3hOdQCEF/z7f9yOO78I7jyh2YIbCNS8Rgiu0bpQQXtgVVDTvBFchfFgDRhjDkFrBJoMaJ43ilBozeI9aDKoLVzT3zR7+XPXwMmYegDWnHLHul1z3Q1wJ/S4kYU3ANS8Rgiu0bpQQXtgVVDTvBFchfFgDRhjDkFrBJoMaJ43ilBozeI9aDKoDdZ06Uh89G9LBVMPgPDCk/9xC/qcGpsNbkDNa4TgGq0LFbQHVgU1zRvBVRgP1oAx5hC0RqDJgOZ5owiF1izegyaD2mBN6s6bvfzZm+BULHgAhBechE8F+O4QN/RlZ5oMal4jBNdoXaigPbAqqGneCK7CeLAGjDGHoDUCTQY0zxtFKLRm8R40GdSGa/DUf8Vz18CbyuABWLPpjtVzj3Tb51K/P0I0w62Emg8hBNdoXaigPbAqqGneCK7CeLAGjDGHoDUCTQY0zxtFKLRm8R40GdQaNTvSXnuukZd80wIMHgBhzck/XvN4v+tGNKuh5kMIwTVaFypoD6wKapo3gqswHqwBY8whaI1AkwHN80YRCq1ZvAdNBrVmzR792tnLnrsd3oI0D4DwghPv2Ih+l8Cdp8cN+BBCcI3WhQraA6uCmuaN4CqMB2vAGHMIWiPQZEDzvFGEQmsW70GTQa1d0x+Pp/5LU4NFHQAhOwQ9bsCHEIJrtC5U0B5YFdQ0bwRXYTxYA8aYQ9AagSYDmueNIhRas3gPmgxq7ZrFvfOFRR8AQQ9BPzkEPoQQXKN1oYL2wKqgpnkjuArjwRowxhyC1gg0GdA8bxSh0JrFe9BkUGvXLP6dLyzpAAj6NcGux7dhrwW/MGxdqKAXglVBTfNGcBXGgzVgjDkErRFoMqB53ihCoTWL96DJoNao2ZH26Ne1PueXLPkACGtOvGP1Y/3cVanvXoQwo3Whgl4IVgU1zRvBVRgP1oAx5hC0RqDJgOZ5owiF1izegyaD2nBNf1Pa6wkbhr7aX4jdOgDG8992+xZc26lwldaFCnohWBXUNG8EV2E8WAPGmEPQGoEmA5rnjSIUWrN4D5oMaoM1Ay/yLIZlHQDh+Sfesa6fm5OD8CKEOcXAeiFYFdQ0bwRXYTxYA1oPuKA9sCqCpjUCTQY0zxtFKLRm8R40GdQWrsFHfddtmvby7lJY9gEwnnfC7ZtSP7e5T93+CDEfbgG9EKwKapo3gqswHqwBrQdc0B5YFUHTGoEmA5rnjSIUWrN4D5oMagvU7MB7bTPe8VvgL5vRDoAgv0/w6IMPbkpzaWNK6Vm4KXohWBXUNG8EV2E8WANaD7igPbAqgqY1Ak0GNM8bRSi0ZvEeNBnUptTcivfWpelJe26JP89fLqMegMjzfv9HG/u+24ALWR8uYh5qyOMtCa7CeLAGtB5wQXtgVQRNawSaDGieN4pQaM3iPWgyqGU1XdqKp/qr7Hf4xqbDbUWR7xgeeXzXhi716/DYrMOW++uFAb9QIbgK48Ea0HrABe2BVRE0rRFoMqB53ihCoTWL96DJoIaaHTDbktz23POq3fnKfims+AEowTPDmrQrrdmV+tUpyYEAfVqdwqcMxAoeDLwlwTVaD7igPbAqgqY1Ak0GNM8bRSi0ZvEeNOBWBLMJdH3a1nXd7K60x/bZyw7dDulnxv8DDKVunsWHvKcAAAAASUVORK5CYII=
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @grant        GM_openInTab
// @connect      *
// @noframes
// @run-at       document-start
// ==/UserScript==

/* ── 分区索引（维护：新增/移动代码后同步更新行号）──────────────────────────
 * A    常量与共享状态（容量/上下文窗口/标注色板/共享状态/设置）  ~L45
 * B    配置与存储（设置持久化 / Drive 备份 / 搜索密钥）         ~L183
 * C    DOM 快照引擎（page-agent 元素定位策略）                 ~L953
 * C2   页面选中内容（选中→LLM 上下文）                          ~L1276
 * D2.5 网络/DOM 观察（记录请求与 DOM 变化供 Agent 推断）        ~L1812
 * D2   DOM 编辑工具辅助（确认/消毒/属性归一）                   ~L2137
 * D3   Agent 工具集（create_ui / TOOL_IMPL / 校验 / server）    ~L2203
 * D4   截图引擎（take_screenshot 渲染层）                       ~L4209
 * E    自定义工具系统（GM_xmlhttpRequest 包装 + 编译执行）      ~L4614
 * F1   阅读标注（高亮/注释，TextQuote + localStorage）          ~L5041
 * F1.5 CSS Custom Highlight 引擎（可选渲染方式）                ~L5413
 * F2   对话锚点（「问 Agent」段落绑定 + 持久化对话）            ~L5672
 * F2.5 翻译（选中文本翻译/释义/联网验证，持久化）               ~L6346
 * F    LLM 客户端（SSE + 超时重试）                             ~L7607
 * G    Agent 循环（系统提示 / 多轮工具循环 / 压缩）             ~L7844
 * G2   子代理（只读研究助手）                                   ~L7845
 * H    Markdown 渲染（XSS 安全）                                ~L8607
 * I    UI / DOM / CSS（PANEL_CSS 样式 + 选区浮条等）            ~L8726
 * I1   浮动布局（FAB/面板拖动与定位持久化）                     ~L9683
 * I1.5 UI 装配（快捷键/会话列表/消息渲染/设置/面板构造）        ~L9943
 * J    启动（bootChat / 初始化挂载）                            ~L12380
 * ───────────────────────────────────────────────────────────────── */

/* ═══════════════════════ 通用 Web Agent ═══════════════════════
 * 自包含的页面 AI 助手（无外部依赖）：
 * - DOM 快照：提取页面可交互元素并编号，参考 alibaba/page-agent 的
 *   元素定位策略（index > text > ariaLabel > role > placeholder > name > selector）
 * - 内置操作工具：点击/输入/按键/下拉/悬停/滚动/读取/跳转/返回
 * - 自定义工具：设置面板 textarea 粘贴 JSON（name/description/parameters/implementation），
 *   implementation 为 JS 函数体字符串，编译后在页面上下文执行，动态加入 Agent 工具集
 * - run_js：执行任意页面 JS（默认关闭，设置开关控制）
 * 注意：自定义工具与 run_js 的代码以页面权限运行，请只粘贴可信代码。
 */
(function () {
  "use strict";

  // Trusted Types 兜底：页面启用 require-trusted-types-for 'script' 时，浏览器会拦截所有
  // innerHTML/insertAdjacentHTML 等字符串赋值（报 "This document requires 'TrustedHTML' assignment"）。
  // 预置默认 policy 透传字符串，避免整个面板在开启 Trusted Types 的页面挂载即失败（mountChat 第一步就炸）。
  // 页面已设默认 policy 或 CSP 白名单禁止创建时静默跳过（try/catch），该页面下内联 HTML 可能仍被拦。
  if (window.trustedTypes && window.trustedTypes.createPolicy && !window.trustedTypes.defaultPolicy) {
    try {
      window.trustedTypes.createPolicy("default", { createHTML: (s) => s });
    } catch (e) {
      /* 页面 CSP 限制创建 policy → 忽略 */
    }
  }

  // ---------- A. 常量与共享状态 ----------
  // ---- 常量：容量 / 阈值 / 上下文窗口 / 标注色板 / 存储 key ----
  const LS_CONVOS = "webassist_conversations";
  const MAX_TOOL_ITERATIONS = 300;
  const RESULT_CAP = 200000;
  const FILE_MAX_CHARS = 500000; // create_file 单文件内容上限（字符），超限拒绝（防撑爆对话存储）
  const MAX_CONVERSATIONS = 500;
  const MAX_SNAPSHOT_ELEMENTS = 80; // 快照里可交互元素上限
  const PAGE_TEXT_CAP = 3000; // 页面正文摘要上限
  // 上下文管理
  const DEFAULT_CONTEXT_WINDOW = 1000000; // 默认 context 窗口（token）：web agent 场景按 100 万配，用户可在设置里显式覆盖
  const COMPACT_RATIO = 0.8; // 超过有效窗口 80% 触发自动压缩（用户指定）
  const RECENT_HISTORY_MAX_TOKENS = 40000; // 模型侧最近上下文最多完整保留 40K token（按 assistant API round）
  const RECENT_HISTORY_MIN_TOKENS = 8000; // 小窗口也至少给近期工作留 8K token
  const HISTORY_TOOL_PREVIEW_CHARS = 1200; // 旧大工具结果只留结构化占位，不把完整 payload 反复回灌
  const MAX_COMPACT_PASSES = 3; // 压缩后复检仍超限时最多继续 3 次，防无进展循环
  // 解析 context 窗口：用户显式设置优先；否则默认 100 万（web agent 配置；不做模型名推断，用户可按实际模型改）
  function resolveContextWindow(userSet) {
    const u = parseInt(userSet, 10) || 0;
    return u > 0 ? u : DEFAULT_CONTEXT_WINDOW;
  }
  // 按 assistant 轮次分组消息（每条 assistant 消息开新组）——压缩摘要的截断单位（借鉴 Claude Code groupMessagesByApiRound）
  function groupMessagesByRounds(msgs) {
    const groups = [];
    let cur = [];
    for (const m of msgs) {
      if (m.role === "assistant" && cur.length) {
        groups.push(cur);
        cur = [m];
      } else {
        cur.push(m);
      }
    }
    if (cur.length) groups.push(cur);
    return groups;
  }
  // 结果易变、跨轮无保留价值的工具（快照类）
  const PAGE_STATE_TOOLS = new Set(["page_snapshot", "get_page_text"]);
  // 阅读标注（按域名 localStorage 隔离）
  const LS_ANNOTATIONS = "wa_annotations";
  const MAX_ANNOTATIONS = 500;
  // 柔和色板（300 级淡色）：高亮/注释背景，避免纯黄纯蓝的刺眼感
  const WA_HL_COLORS = {
    yellow: "rgba(252,211,77,.42)", // amber-300 柔黄
    green: "rgba(134,239,172,.38)", // green-300 柔绿
    blue: "rgba(147,197,253,.42)", // blue-300 柔蓝
    pink: "rgba(249,168,212,.38)", // pink-300 柔粉
  };
  const WA_HL_ORDER = ["yellow", "green", "blue", "pink"];
  // 宿主站点让位（按域名 localStorage）：站点自行实现了选中交互（如微信读书划线/笔记）时隐藏本脚本选区操作条
  const LS_HOST_SELECTION = "wa_host_takes_selection";
  // 联网搜索（anysearch）：内部脚本直接内置 API key（仅脚本内部使用，勿外传）
  const ANYSEARCH_API_KEY = "";

  // ---- 页面共享状态（__waState 跨脚本/跨加载复用）与全局设置 ----
  // 与 pikpak 脚本一致：@grant unsafeWindow；防御性兼容，未定义时回退 window
  const GLOBAL = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
  const SHARED = GLOBAL.__waState || (GLOBAL.__waState = {});
  const DEFAULT_CHAT_SETTINGS = { apiBase: "", apiKey: "", model: "", xlateModel: "", visionModel: "", memoryRaw: "", contextWindow: DEFAULT_CONTEXT_WINDOW, shortcutKey: "a", runJsEnabled: false, domToolsEnabled: true, showUsageStats: false, maxTurns: 500, globalToolsRaw: "", siteToolsRaw: "", fabPos: null, panelPos: null, panelSize: null, hlColor: "yellow", noteColor: "blue", customSystemPrompt: "", hlEngine: "mark", selTranslateKey: "alt+t", selHighlightKey: "alt+y", selNoteKey: "alt+n", serverUrl: "", driveAutoBackup: false };
  let chatSettings = SHARED.settings || { ...DEFAULT_CHAT_SETTINGS };
  let convData = SHARED.convData || { currentId: null, conversations: {} };
  SHARED.settings = chatSettings;
  SHARED.convData = convData;
  // ---------- 多会话并行基础设施 ----------
  // activeConvId：当前激活标签会话（运行时指针）；convData.currentId 是其持久化镜像（刷新恢复/跨脚本共享依赖）
  let activeConvId = null;
  // 工具执行上下文：每次工具调用前由 runAgent / inline 设置，工具内经 ctxSignal/ctxConvId 取本会话的信号与会话 id。
  // 规约：TOOL_IMPL 内禁止在 await 之后读取 activeRunCtx / ctxSignal()，跨 await 使用需先在调用时刻快照局部变量。
  let activeRunCtx = null; // { convId, signal }
  const activeRunCtxFrames = [];
  const ctxSignal = () => (activeRunCtx ? activeRunCtx.signal : null);
  const ctxConvId = () => (activeRunCtx ? activeRunCtx.convId : null);
  // 并发工具可能按任意顺序结束；失效 frame 从栈尾统一回收，避免旧 finally 覆盖仍在运行的上下文。
  async function withRunCtx(ctx, fn) {
    const frame = { ctx, active: true };
    activeRunCtxFrames.push(frame);
    activeRunCtx = ctx;
    try {
      return await fn();
    } finally {
      frame.active = false;
      while (activeRunCtxFrames.length && !activeRunCtxFrames[activeRunCtxFrames.length - 1].active) {
        activeRunCtxFrames.pop();
      }
      const current = activeRunCtxFrames[activeRunCtxFrames.length - 1];
      activeRunCtx = current ? current.ctx : null;
    }
  }
  // ---------- per-session 运行状态 ----------
  // convId -> ConvState：持久态（会话生命周期内有效）与运行态（单次 runAgent 生命周期）合一存储；
  // 会话删除时同步 convStates.delete。一个会话同时只有一个 run（入口按 st.streaming 串行），
  // 因此运行态字段存 RunState 等价于每 run 一份，无冲突。
  // 会话用量统计初始化：优先读已持久化 conv.stats；历史会话（无 stats）按消息历史补算轮次
  // （每个 assistant 消息 = 一轮 LLM 调用；summary 压缩摘要不计）。token 类字段历史无法还原，0 起算。
  function initConvStats(conv) {
    if (!conv) return { turns: 0, totalTokens: 0, lastPromptTokens: 0, lastLatencyMs: 0 };
    const s = conv.stats || {};
    return {
      turns: s.turns != null ? s.turns : (Array.isArray(conv.messages) ? conv.messages.filter((m) => m.role === "assistant").length : 0),
      totalTokens: s.totalTokens || 0,
      lastPromptTokens: s.lastPromptTokens || 0,
      lastLatencyMs: s.lastLatencyMs || 0,
    };
  }
  const convStates = new Map();
  function createAgentState(sessionId, conversation) {
    const init = initConvStats(conversation);
    return {
      convId: sessionId,
      draft: "",
      steerPending: [],
      scrollPaused: false,
      scrollTop: 0,
      autoScrollTop: null,
      scrollSettling: false,
      scrollSettleSeq: 0,
      compacting: false,
      editingId: null,
      turns: init.turns,
      totalTokens: init.totalTokens,
      lastPromptTokens: init.lastPromptTokens,
      lastLatencyMs: init.lastLatencyMs,
      streaming: false,
      controller: null,
      assistantNode: null,
      assistantMsg: null,
      thinkStep: null,
      renderPending: "",
      renderLen: 0,
      renderTimer: null,
      finishedUnseen: false,
    };
  }
  function getState(convId) {
    let st = convStates.get(convId);
    if (!st) {
      const init = initConvStats(convData.conversations[convId]); // 历史会话初始化统计
      // 首次加载即把基线固化到 conv.stats：无持久化统计的会话在此冻结轮次基线，
      // 后续压缩（消息折叠）不再按压缩后消息数重算、丢历史计数；recordTurn 继续递增
      const conv0 = convData.conversations[convId];
      if (conv0 && !(conv0.stats && conv0.stats.turns != null)) {
        conv0.stats = init;
        saveConversations();
      }
      st = createAgentState(convId, convData.conversations[convId]);
      convStates.set(convId, st);
    }
    return st;
  }
  function resetRunFields(st) {
    Object.assign(st, {
      streaming: false,
      controller: null,
      assistantNode: null,
      assistantMsg: null,
      thinkStep: null,
      renderPending: "",
      renderLen: 0,
      renderTimer: null,
    });
  }
  // ---- 全局交互状态：弹窗回调 / 页面选区 / 自定义工具实例 ----
  let confirmCallback = null; // 二次确认弹框回调
  let confirmExtraCallback = null; // 确认弹框次要动作回调（如「不再提醒」）
  // 页面选中内容（用户选中元素/文字，作为 LLM 上下文注入）
  let pageSelection = null; // { text, elInfo, ts }
  // 鼠标按下选择中：选区浮条在选择结束（mouseup）后才弹出，避免选择过程中随选区跳来跳去
  let selSelecting = false;
  // 运行时自定义工具（编译后的实例）：[{name, def, impl}]
  let customTools = [];

  // ---------- B. 配置与存储 ----------
  // GM 存储：按脚本共享、跨域名（全局设置/全局 skills）
  // localStorage：按域名隔离（本站 skills / 对话）
  const LS_SITE_TOOLS = "webassist_site_tools";
  const LS_SITE_MEMORY = "webassist_site_memory";
  const LS_SITE_CUSTOM_PROMPT = "webassist_site_custom_prompt";
  const MEMORY_MAX = 4000; // 长期记忆单作用域注入上限（字符），超出保留最新（头部丢弃）
  const GM_SETTINGS_KEY = "wa_settings";

  // ---------- Google Drive 云端备份（纯前端 OAuth 授权，无 server 依赖） ----------
  const GM_DRIVE_TOKEN_KEY = "wa_drive_token";
  // Web 类型 OAuth client（用户自建，凭据见 tampermonkey.web-assist-drive.client.json）。
  // redirect_uri 用 loopback（http://localhost）：不校验发起 origin、无需预注册 JavaScript 源，
  // 任意站点可用（@match *://*/*），适合开源分发；postmessage 模式需 client 预注册来源、对通用脚本不可行。
  // 需在 Google Cloud Console 把 http://localhost 加入该 client 的「授权重定向 URI」。
  const DRIVE_OAUTH_CLIENT = {
    client_id: "741158378245-gfigor5kq0oemb3h36pqvc80mogokdt2.apps.googleusercontent.com",
    client_secret: "",
    redirect_uri: "http://localhost",
  };
  const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
  const DRIVE_FOLDER_NAME = "WebAssist Backup";
  const DRIVE_BACKUP_FILE = "webassist-backup.json";

  // token 读取/保存（GM 存储，不进 localStorage/network_log）
  function getDriveToken() {
    return gmGet(GM_DRIVE_TOKEN_KEY, null);
  }
  function saveDriveToken(tok) {
    gmSet(GM_DRIVE_TOKEN_KEY, tok);
  }
  // 保证有有效 access_token：过期则用 refresh_token 刷新（GM_xmlhttpRequest，不进 network_log）
  function ensureDriveToken() {
    const tok = getDriveToken();
    if (tok && tok.access_token && tok.expiry_date && tok.expiry_date > Date.now() + 60000) return Promise.resolve(tok);
    if (tok && tok.refresh_token) {
      return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          method: "POST",
          url: "https://oauth2.googleapis.com/token",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          data:
            `client_id=${encodeURIComponent(DRIVE_OAUTH_CLIENT.client_id)}` +
            `&client_secret=${encodeURIComponent(DRIVE_OAUTH_CLIENT.client_secret)}` +
            `&refresh_token=${encodeURIComponent(tok.refresh_token)}&grant_type=refresh_token`,
          onload: (r) => {
            try {
              const d = JSON.parse(r.responseText || "{}");
              if (r.status >= 200 && r.status < 300 && d.access_token) {
                const nt = { ...tok, access_token: d.access_token, expiry_date: Date.now() + (d.expires_in || 3600) * 1000 };
                saveDriveToken(nt);
                resolve(nt);
              } else reject(new Error("刷新 token 失败: " + String(d.error || r.status)));
            } catch (e) { reject(e); }
          },
          onerror: () => reject(new Error("刷新 token 网络失败")),
        });
      });
    }
    return Promise.reject(new Error("未连接 Google Drive（请先在设置中授权）"));
  }
  // Drive REST API 封装（GM_xmlhttpRequest 带 Bearer；响应 JSON 解析；空响应返回 {}）
  function driveRequest(method, url, body, extraHeaders) {
    return new Promise((resolve, reject) => {
      ensureDriveToken().then((tok) => {
        GM_xmlhttpRequest({
          method,
          url,
          headers: { Authorization: "Bearer " + tok.access_token, "Content-Type": "application/json", ...(extraHeaders || {}) },
          // body 为对象时显式 JSON.stringify：GM_xmlhttpRequest 不会自动序列化对象，直接传对象会被转成
          // "[object Object]" 导致 Drive API 400 parseError（如 ensureDriveFolder 创建文件夹、上传 meta）
          data: body === undefined || body === null ? undefined : typeof body === "string" ? body : JSON.stringify(body),
          onload: (r) => {
            try {
              if (r.status >= 200 && r.status < 300) resolve(r.responseText ? JSON.parse(r.responseText) : {});
              else reject(new Error("Drive API " + r.status + ": " + String(r.responseText || "").slice(0, 300)));
            } catch (e) { reject(e); }
          },
          onerror: () => reject(new Error("Drive 请求失败（网络）")),
        });
      }).catch(reject);
    });
  }
  // OAuth 授权：打开授权页（loopback 模式，用户点「连接」触发，纯前端）。
  // 授权完成后浏览器跳转 http://localhost（本机无服务时显示「无法访问」错误页，属正常），
  // 地址栏 URL 形如 http://localhost/?code=xxx&scope=...——复制 code 参数粘贴到设置面板「授权码」
  // 输入框回车完成连接（driveAuthManual）。不校验发起 origin、无需预注册任何来源，任意站点可用（适合开源分发）。
  // 打开授权窗口：优先 GM_openInTab（TM 沙箱可靠、不受弹窗拦截）；无 GM 环境兜底 window.open
  function openDriveAuthWindow(url) {
    if (typeof GM_openInTab === "function") {
      GM_openInTab(url, { active: true, setParent: true });
      return true;
    }
    return !!window.open(url, "_blank", "width=520,height=620");
  }
  function driveAuthStart() {
    const { client_id, redirect_uri } = DRIVE_OAUTH_CLIENT;
    const url =
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(client_id)}` +
      `&redirect_uri=${encodeURIComponent(redirect_uri)}&response_type=code` +
      `&scope=${encodeURIComponent(DRIVE_SCOPE)}&access_type=offline&prompt=consent&include_granted_scopes=true`;
    openDriveAuthWindow(url);
    notify("已打开 Google 授权页。授权后浏览器会跳转到本机页面（可能显示「无法访问此网站」，属正常）——请从地址栏 URL 复制 code= 的参数（code 到 & 之前的部分），粘贴到「授权码」输入框后回车完成连接。", "info");
  }
  // 手动用授权码换 token（loopback 主路径：授权后复制地址栏 code 粘贴到输入框）
  function driveAuthManual(code) {
    const c = String(code || "").trim();
    if (!c) return Promise.reject(new Error("授权码为空"));
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "POST",
        url: "https://oauth2.googleapis.com/token",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        data:
          `code=${encodeURIComponent(c)}` +
          `&client_id=${encodeURIComponent(DRIVE_OAUTH_CLIENT.client_id)}` +
          `&client_secret=${encodeURIComponent(DRIVE_OAUTH_CLIENT.client_secret)}` +
          `&redirect_uri=${encodeURIComponent(DRIVE_OAUTH_CLIENT.redirect_uri)}&grant_type=authorization_code`,
        onload: (r) => {
          try {
            const d = JSON.parse(r.responseText || "{}");
            if (r.status >= 200 && r.status < 300 && d.access_token) {
              saveDriveToken({ access_token: d.access_token, refresh_token: d.refresh_token, expiry_date: Date.now() + (d.expires_in || 3600) * 1000, scope: d.scope });
              resolve(d);
            } else reject(new Error("换取 token 失败: " + String(d.error || r.status)));
          } catch (e) { reject(e); }
        },
        onerror: () => reject(new Error("换取 token 网络失败")),
      });
    });
  }
  // 找到（或创建）备份文件夹，返回 folder id
  async function ensureDriveFolder() {
    const q = `name='${DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    const list = await driveRequest("GET", `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)`);
    if (list.files && list.files.length) return list.files[0].id;
    const created = await driveRequest("POST", "https://www.googleapis.com/drive/v3/files", { name: DRIVE_FOLDER_NAME, mimeType: "application/vnd.google-apps.folder" });
    return created.id;
  }
  // 打包本地数据（配置/会话/站点数据/标注/任务状态/全局存储）
  function buildDriveBackupPayload() {
    const getLS = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
    // chatSettings 剥离本站字段（已全量入 siteData，避免恢复时 Object.assign 污染当前 host 的 site 配置）
    const settings = { ...chatSettings };
    delete settings.siteToolsRaw;
    delete settings.siteMemoryRaw;
    delete settings.siteCustomSystemPrompt;
    const p = {
      app: "web-assist",
      version: 2,
      ts: Date.now(),
      host: location.host,
      chatSettings: settings,
      convData: { currentId: convData.currentId, conversations: convData.conversations || {} },
      siteData: loadSiteData(), // 全量：所有已访问站点的 site 配置（GM 共享，可跨站导出）
      annotations: getLS(LS_ANNOTATIONS),
      taskState: getLS(LS_TASK_STATE),
    };
    try { p.globalStore = GM_getValue(GM_GLOBAL_STORE, null); } catch (e) {}
    return p;
  }
  // 用云端 payload 覆盖本地（原地 mutate 保持 SHARED 引用一致）；调用前需用户确认
  function applyDriveBackupPayload(p) {
    const prevServerUrl = chatSettings.serverUrl;
    if (p.chatSettings && typeof p.chatSettings === "object") {
      saveSettings(p.chatSettings);
    }
    if (normalizeServerUrl(chatSettings.serverUrl) !== normalizeServerUrl(prevServerUrl)) {
      serverStatus = null;
      probeServerHealth();
    }
    // 会话级字段按站点隔离：仅备份来源（payload.host）与当前站一致时才恢复，避免用 A 站备份覆盖 B 站会话；
    // 无 host 字段（version 1 旧备份）视为匹配（兼容）。配置级（siteData/全局设置/globalStore）始终全量恢复
    const hostMatch = !p.host || String(p.host) === location.host;
    if (hostMatch && p.convData && p.convData.conversations && typeof p.convData.conversations === "object") {
      convData.conversations = p.convData.conversations;
      const ids = Object.keys(convData.conversations);
      convData.currentId = p.convData.currentId && convData.conversations[p.convData.currentId]
        ? p.convData.currentId
        : (ids[0] || null);
      saveConversations();
      saveConversations.flush();
    }
    const restoreLS = (k, field) => {
      if (!Object.prototype.hasOwnProperty.call(p, field)) return;
      try {
        if (p[field] === null) localStorage.removeItem(k);
        else if (p[field] !== undefined) localStorage.setItem(k, p[field]);
      } catch (e) {}
    };
    // site 配置：version 2 全量写回 GM（所有站点）；version 1 单值写当前站点
    if (p.siteData && typeof p.siteData === "object") {
      saveSiteData(p.siteData);
    } else {
      const all = loadSiteData();
      all[location.host] = { tools: p.siteTools || "", memory: p.siteMemory || "", customPrompt: p.siteCustomPrompt || "" };
      saveSiteData(all);
    }
    if (hostMatch) {
      restoreLS(LS_ANNOTATIONS, "annotations");
      restoreLS(LS_TASK_STATE, "taskState");
    }
    if (Object.prototype.hasOwnProperty.call(p, "globalStore") && p.globalStore !== undefined) {
      try { GM_setValue(GM_GLOBAL_STORE, p.globalStore); } catch (e) {}
    }
    // 恢复后按新全量刷新当前站点内存值（siteData 可能来自其他站点备份，保证 chatSettings 与 GM 一致）
    const cur = getSiteSettings(location.host);
    chatSettings.siteToolsRaw = cur.tools || "";
    chatSettings.siteMemoryRaw = cur.memory || "";
    chatSettings.siteCustomSystemPrompt = cur.customPrompt || "";
  }
  // 恢复后实时生效：chatSettings/convData 已被覆盖，无需刷新页面——重编译自定义工具、重建对话列表与消息区、
  // 同步激活指针（恢复的 currentId 有效则切过去，否则取第一个会话）、设置表单若打开则重填
  function refreshAfterDriveRestore() {
    const convs = convData.conversations || {};
    const ids = Object.keys(convs);
    const target = convData.currentId && convs[convData.currentId] ? convData.currentId : (ids[0] || null);
    let needsSave = false;
    if (target) {
      needsSave = convData.currentId !== target;
      setActiveConv(target);
    } else {
      setActiveConv(uid("c_"));
      convData.conversations[convData.currentId] = { id: convData.currentId, title: "新对话", createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
      needsSave = true;
    }
    if (needsSave) {
      saveConversations();
      saveConversations.flush();
    }
    const titleEl = document.getElementById("pc-title");
    const conv = convData.conversations[activeConvId];
    if (titleEl && conv) titleEl.textContent = conv.title;
    renderConvList();
    renderMessages();
    clearAllHighlightVisual();
    renderAnnotations();
    updateStatsBar();
    applyFabPos();
    positionPanel();
    compileCustomTools(); // chatSettings 的 tools raw 可能被覆盖，按新配置重编译
    updateToolsBadge();
    const settings = document.getElementById("pc-settings");
    if (settings && settings.classList.contains("pc-open")) openSettings(); // 表单若打开：重填恢复后的值
  }
  // 上传备份到 Drive（覆盖同名文件）
  async function backupToDrive() {
    const folderId = await ensureDriveFolder();
    const payload = JSON.stringify(buildDriveBackupPayload());
    const q = `name='${DRIVE_BACKUP_FILE}' and '${folderId}' in parents and trashed=false`;
    const list = await driveRequest("GET", `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id)`);
    const oldId = list.files && list.files[0] ? list.files[0].id : null;
    const boundary = "wa_" + Date.now().toString(36);
    const meta = JSON.stringify({ name: DRIVE_BACKUP_FILE, parents: [folderId] });
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${payload}\r\n` +
      `--${boundary}--`;
    const up = await driveRequest(
      "POST",
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",
      body,
      { "Content-Type": "multipart/related; boundary=" + boundary }
    );
    if (oldId && oldId !== up.id) { try { await driveRequest("DELETE", `https://www.googleapis.com/drive/v3/files/${oldId}`); } catch (e) {} }
    return { ok: true, bytes: payload.length, id: up.id };
  }
  // 下载并校验云端备份（driveRequest 已 JSON.parse）
  async function fetchDriveBackup() {
    const folderId = await ensureDriveFolder();
    const q = `name='${DRIVE_BACKUP_FILE}' and '${folderId}' in parents and trashed=false`;
    const list = await driveRequest("GET", `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime,size)`);
    if (!list.files || !list.files.length) return { ok: false, error: "云端没有备份文件" };
    const f = list.files[0];
    const payload = await driveRequest("GET", `https://www.googleapis.com/drive/v3/files/${f.id}?alt=media`);
    if (!payload || payload.app !== "web-assist") return { ok: false, error: "不是 web-assist 备份文件" };
    const convCount = payload.convData && payload.convData.conversations ? Object.keys(payload.convData.conversations).length : 0;
    return { ok: true, payload, meta: { name: f.name, ts: payload.ts ? new Date(payload.ts).toLocaleString() : "?", convCount, size: f.size } };
  }
  // 断开连接（清除本地 token；强操作，二次确认）
  function disconnectDrive() {
    openConfirm(
      "确认断开 Google Drive？断开后需重新授权才能备份/恢复，已保存在云端的备份不受影响。",
      () => {
        gmSet(GM_DRIVE_TOKEN_KEY, null);
        refreshDriveStatusLine();
        notify("已断开 Google Drive", "info");
      },
      "确认断开"
    );
  }
  // 测试连接：验证当前 token 是否有效（读取 Drive 账号信息，drive.file scope 覆盖 about.get）。
  // 返回 promise 供调用方管理按钮忙态（finally 恢复）
  function testDriveConnection() {
    return driveRequest("GET", "https://www.googleapis.com/drive/v3/about?fields=user")
      .then((d) => {
        const email = d && d.user && d.user.emailAddress;
        notify(`✅ Drive 连接正常${email ? "（" + email + "）" : ""}`, "success");
      })
      .catch((e) => {
        const msg = String((e && e.message) || "");
        notify(
          `连接异常: ${msg}${/401|invalid_grant|invalid_token|expired/i.test(msg) ? "（token 可能已失效，请断开后重新授权）" : ""}`,
          "error"
        );
      });
  }
  // Drive 按钮忙态（备份/恢复/测试执行中禁用 + 显示进行中文本）
  const driveBusy = { test: false, backup: false, restore: false };
  // 设置面板状态行 + 按钮可用性刷新（未连接 / 已连接）
  // 未连接：连接/提交可用，测试/备份/恢复/断开禁用；已连接：反向；执行中的按钮保持禁用。
  // 授权码提交按钮状态也由此统一管理
  function refreshDriveStatusLine() {
    const el = document.getElementById("pc-drive-status");
    if (!el) return;
    const tok = getDriveToken();
    const connected = !!(tok && tok.access_token);
    if (connected) {
      el.className = "pc-service-status-icon pc-ok";
      el.title = "已连接 Google Drive（token 已保存）";
    } else {
      el.className = "pc-service-status-icon";
      el.title = "未连接 Google Drive";
    }
    const conn = document.getElementById("pc-drive-connect");
    if (conn) {
      conn.disabled = connected;
      conn.title = connected ? "已连接（如需更换账号请先断开）" : "打开 Google 授权页获取授权码";
    }
    // 已连接后授权码输入行不再需要（换账号需先断开重新授权）——整行隐藏
    const codeRow = document.getElementById("pc-drive-code-row");
    if (codeRow) codeRow.style.display = connected ? "none" : "flex";
    const codeEl = document.getElementById("pc-drive-code");
    if (codeEl) codeEl.disabled = connected;
    const submitEl = document.getElementById("pc-drive-code-submit");
    if (submitEl) submitEl.disabled = connected;
    // 执行中的按钮（driveBusy）保持禁用，不受连接态影响；断开无执行过程
    const setBtn = (id, busy) => {
      const b = document.getElementById(id);
      if (b) b.disabled = busy || !connected;
    };
    setBtn("pc-drive-test", driveBusy.test);
    setBtn("pc-drive-backup", driveBusy.backup);
    setBtn("pc-drive-restore", driveBusy.restore);
    setBtn("pc-drive-disconnect", false);
    refreshSettingsOverview();
  }
  // 设置面板 Drive 区按钮绑定（mountChat 建 modal 后调用一次；card 用 querySelector——
  // modal 此时尚未 append 到 document，getElementById 会 miss）
  function bindDriveUi(card) {
    const q = (id) => (card ? card.querySelector("#" + id) : document.getElementById(id));
    const btn = q("pc-drive-connect");
    if (btn) btn.addEventListener("click", driveAuthStart);
    const t = q("pc-drive-test");
    if (t) t.addEventListener("click", () => {
      if (driveBusy.test) return;
      driveBusy.test = true;
      const oldText = t.textContent;
      t.textContent = "测试中…";
      refreshDriveStatusLine();
      testDriveConnection()
        .finally(() => { driveBusy.test = false; t.textContent = oldText; refreshDriveStatusLine(); });
    });
    const d = q("pc-drive-disconnect");
    if (d) d.addEventListener("click", disconnectDrive);
    const b = q("pc-drive-backup");
    if (b) b.addEventListener("click", () => {
      if (driveBusy.backup) return;
      driveBusy.backup = true;
      const oldText = b.textContent;
      b.textContent = "备份中…";
      refreshDriveStatusLine();
      backupToDrive()
        .then((r) => notify(`✅ 已备份到 Google Drive（${(r.bytes / 1024).toFixed(1)} KB）`, "success"))
        .catch((e) => notify("备份失败: " + e.message, "error"))
        .finally(() => { driveBusy.backup = false; b.textContent = oldText; refreshDriveStatusLine(); });
    });
    const r = q("pc-drive-restore");
    if (r) r.addEventListener("click", () => {
      if (driveBusy.restore) return;
      driveBusy.restore = true;
      const oldText = r.textContent;
      r.textContent = "恢复中…";
      refreshDriveStatusLine();
      fetchDriveBackup()
        .then((res) => {
          if (!res.ok) return notify(res.error || "获取备份失败", "error");
          const m = res.meta;
          openConfirm(
            `将用云端备份覆盖本地配置与会话（备份时间 ${m.ts}，${m.convCount} 条会话，${m.size} 字节）。\n⚠️ 本地未备份的数据将被覆盖，确认继续？`,
            () => {
              applyDriveBackupPayload(res.payload);
              refreshAfterDriveRestore(); // 实时生效：不刷新页面即更新对话/设置/工具
              notify("✅ 已从 Google Drive 恢复", "success");
            },
            "确认恢复"
          );
        })
        .catch((e) => notify("恢复失败: " + e.message, "error"))
        .finally(() => { driveBusy.restore = false; r.textContent = oldText; refreshDriveStatusLine(); });
    });
    // 授权码提交：输入框 Enter 或「提交」按钮；提交后清空并统一刷新状态（成功连接 / 失败恢复按钮可用）
    const code = q("pc-drive-code");
    const submit = q("pc-drive-code-submit");
    const submitCode = () => {
      if (!code || !submit || submit.disabled) return;
      const v = code.value.trim();
      if (!v) return;
      submit.disabled = true; // 防重复提交
      driveAuthManual(v)
        .then(() => { code.value = ""; notify("✅ Google Drive 已连接", "success"); })
        .catch((err) => notify("授权失败: " + err.message, "error"))
        .finally(() => refreshDriveStatusLine());
    };
    if (code) code.addEventListener("keydown", (e) => { if (e.key === "Enter") submitCode(); });
    if (submit) submit.addEventListener("click", submitCode);
    refreshDriveStatusLine();
  }
  // 设置面板 Server 备份区按钮绑定（复用 bindDriveUi 模式；card 用 querySelector）
  function bindServerBackupUi(card) {
    const q = (id) => (card ? card.querySelector("#" + id) : document.getElementById(id));
    const b = q("pc-server-backup");
    if (b) b.addEventListener("click", () => {
      if (b.disabled) return;
      b.disabled = true;
      const oldText = b.textContent;
      b.textContent = "备份中…";
      backupToServer()
        .then((r) => notify(`✅ 已备份到本地 Server（${((r.bytes || 0) / 1024).toFixed(1)} KB）`, "success"))
        .catch((e) => notify("备份失败: " + e.message, "error"))
        .finally(() => { b.disabled = false; b.textContent = oldText; });
    });
    const r = q("pc-server-restore");
    if (r) r.addEventListener("click", () => {
      if (r.disabled) return;
      r.disabled = true;
      const oldText = r.textContent;
      r.textContent = "恢复中…";
      fetchServerBackup()
        .then((res) => {
          const crossSite = res.meta.fromOrigin && String(res.meta.fromOrigin) !== location.host;
          openConfirm(
            `将用 Server 备份恢复${crossSite ? `（备份来自 ${res.meta.fromOrigin}，非当前站点）` : ""}：${crossSite ? "所有站点配置与全局设置将被覆盖，会话保留当前站点的现有内容" : "本地配置与会话将被覆盖"}（备份时间 ${res.meta.ts}，${(res.meta.bytes / 1024).toFixed(1)} KB）。\n⚠️ 本地未备份的数据将被覆盖，确认继续？`,
            () => {
              applyDriveBackupPayload(res.payload);
              refreshAfterDriveRestore(); // 实时生效：不刷新页面即更新对话/设置/工具
              notify("✅ 已从 Server 恢复", "success");
            },
            "确认恢复"
          );
        })
        .catch((e) => notify("恢复失败: " + e.message, "error"))
        .finally(() => { r.disabled = false; r.textContent = oldText; });
    });
  }
  // 自动备份：会话保存后若开启且已连接，延迟 30s 静默上传
  let driveAutoBackupTimer = null;
  function cancelDriveAutoBackup() {
    if (driveAutoBackupTimer === null) return;
    clearTimeout(driveAutoBackupTimer);
    driveAutoBackupTimer = null;
  }
  function maybeScheduleAutoBackup() {
    if (!chatSettings.driveAutoBackup || !getDriveToken()) {
      cancelDriveAutoBackup();
      return;
    }
    cancelDriveAutoBackup();
    driveAutoBackupTimer = setTimeout(() => {
      driveAutoBackupTimer = null;
      if (!chatSettings.driveAutoBackup || !getDriveToken()) return;
      backupToDrive().then(() => notify("已自动备份到 Google Drive", "success")).catch(() => {});
    }, 30000);
  }

  function gmGet(key, fallback) {
    try {
      const v = GM_getValue(key);
      return v === undefined || v === null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }
  function gmSet(key, value) {
    try {
      GM_setValue(key, value);
    } catch (e) {
      console.log(`gmSet err: ${e.message}`);
    }
  }
  // 站点级配置（site tools/memory/customPrompt）统一存 GM（脚本级共享、按 host 区分）：
  // GM 存储跨域名共享 → Drive 备份能从任意站点导出全部站点的配置（单文件全量）；
  // 同时用 location.host 作 key 保留「不同站点不同配置」的定制能力。结构：{ [host]: {tools,memory,customPrompt} }
  const GM_SITE_DATA = "wa_site_data";
  function loadSiteData() {
    try {
      const d = gmGet(GM_SITE_DATA, {});
      return d && typeof d === "object" ? d : {};
    } catch (e) {
      return {};
    }
  }
  function saveSiteData(all) {
    // 全空条目不落 GM：无配置的站点不占存储/备份空间（读时缺条目即空配置，行为不变）
    for (const h of Object.keys(all)) {
      const s = all[h] || {};
      if (!s.tools && !s.memory && !s.customPrompt) delete all[h];
    }
    try {
      gmSet(GM_SITE_DATA, all);
    } catch (e) {}
  }
  function getSiteSettings(host) {
    return loadSiteData()[host] || {};
  }
  // 写当前站点的 site 配置（合并进全量 map 后落 GM）
  function patchSiteSettings(patch) {
    const all = loadSiteData();
    const host = location.host;
    all[host] = { ...(all[host] || {}), ...patch };
    saveSiteData(all);
    return all;
  }
  function debounce(fn, ms) {
    let t;
    const d = (...args) => {
      clearTimeout(t);
      t = setTimeout(() => {
        t = null;
        fn(...args);
      }, ms);
    };
    // flush：立即执行挂起的调用并清定时器（保存类 debounce 在刷新/关闭前同步落盘用）
    d.flush = () => {
      if (t) {
        clearTimeout(t);
        t = null;
        fn();
      }
    };
    return d;
  }
  // ---------- 长程任务状态存档（var_save/var_load/var_clear）----------
  // 按对话隔离；localStorage 按域名天然隔离。agent 长程任务中主动保存/恢复关键状态。
  const LS_TASK_STATE = "webassist_task_state"; // { [convId]: { [name]: {v, savedAt, size} } }
  const TASK_STATE_TTL = 7 * 24 * 3600 * 1000; // 存档有效期 7 天
  const TASK_STATE_MAX_VAL = 256 * 1024; // 单变量上限 256K 字符（UTF-16 码元，与 localStorage 配额同单位）
  const TASK_STATE_MAX_PER_CONV = 1024 * 1024; // 每对话预算 1M 字符，超出删最旧
  function taskStateLoad() {
    try {
      return JSON.parse(localStorage.getItem(LS_TASK_STATE)) || {};
    } catch (e) {
      return {};
    }
  }
  function taskStateSave(s) {
    try {
      localStorage.setItem(LS_TASK_STATE, JSON.stringify(s));
      return true;
    } catch (e) {
      console.log(`taskState save err: ${e.message}`);
      return false;
    }
  }
  // 变量名保留字：__proto__/prototype/constructor 会污染对象原型或覆盖既有语义，__waStore 代码级入口可能传入
  const TASK_STATE_RESERVED = new Set(["__proto__", "prototype", "constructor"]);
  function varStoreSave(name, value, convId) {
    convId = convId || ctxConvId() || activeConvId;
    if (!convId) return { ok: false, error: "无当前对话" };
    if (TASK_STATE_RESERVED.has(name)) return { ok: false, error: `变量名 ${name} 为保留名，无法保存` };
    let size;
    try {
      size = JSON.stringify(value).length;
    } catch (e) {
      return { ok: false, error: "值必须 JSON 可序列化（不含函数/循环引用）" };
    }
    if (size > TASK_STATE_MAX_VAL) return { ok: false, error: `值过大(${size} 字符 > ${TASK_STATE_MAX_VAL} 字符)` };
    const s = taskStateLoad();
    const conv = s[convId] || (s[convId] = {});
    // 预算：替换后总大小超限时删最旧（保留当前 name），返回被删名单供 agent 感知，避免静默丢状态
    const prevSize = conv[name] ? conv[name].size : 0;
    let total = 0;
    for (const k in conv) total += conv[k].size;
    let need = total - prevSize + size;
    const evicted = [];
    if (need > TASK_STATE_MAX_PER_CONV) {
      const oldest = Object.keys(conv).filter((k) => k !== name).sort((a, b) => conv[a].savedAt - conv[b].savedAt);
      for (const k of oldest) {
        if (need <= TASK_STATE_MAX_PER_CONV) break;
        need -= conv[k].size;
        total -= conv[k].size;
        delete conv[k];
        evicted.push(k);
      }
    }
    conv[name] = { v: value, savedAt: Date.now(), size };
    if (!taskStateSave(s)) return { ok: false, error: "存档写入失败（localStorage 配额不足）", evicted };
    return { ok: true, name, size, evicted };
  }
  function varStoreLoad(name, convId) {
    convId = convId || ctxConvId() || activeConvId;
    if (!convId) return { ok: false, error: "无当前对话" };
    const s = taskStateLoad();
    const conv = s[convId];
    const now = Date.now();
    if (name !== undefined && name !== null && name !== "") {
      const e = conv && conv[name];
      if (!e) return { ok: true, found: false, name };
      if (now - e.savedAt > TASK_STATE_TTL) {
        delete conv[name];
        taskStateSave(s);
        return { ok: true, found: false, name };
      }
      return { ok: true, found: true, name, value: e.v };
    }
    if (!conv || !Object.keys(conv).length) return { ok: true, found: false, keys: [], values: {} };
    let touched = false;
    const keys = [];
    const values = {};
    for (const k of Object.keys(conv)) {
      const e = conv[k];
      if (now - e.savedAt > TASK_STATE_TTL) {
        delete conv[k];
        touched = true;
        continue;
      }
      keys.push(k);
      values[k] = e.v;
    }
    if (touched) taskStateSave(s);
    return { ok: true, found: keys.length > 0, keys, values };
  }
  function varStoreClear(name, convId) {
    convId = convId || ctxConvId() || activeConvId;
    if (!convId) return { ok: false, error: "无当前对话" };
    const s = taskStateLoad();
    const conv = s[convId];
    if (!conv) return { ok: true, cleared: 0 };
    if (name !== undefined && name !== null) {
      const had = name in conv;
      if (!had) return { ok: true, cleared: 0 };
      delete conv[name];
      taskStateSave(s);
      return { ok: true, cleared: 1, name };
    }
    const n = Object.keys(conv).length;
    delete s[convId];
    taskStateSave(s);
    return { ok: true, cleared: n };
  }
  // 每次请求组装 system 时检测指定会话是否有未完成任务存档，返回注入提示（无则空串）
  function taskStateResumeHint(convId) {
    convId = convId || ctxConvId() || activeConvId;
    if (!convId) return "";
    const conv = taskStateLoad()[convId];
    if (!conv) return "";
    const now = Date.now();
    const live = Object.keys(conv).filter((k) => now - conv[k].savedAt <= TASK_STATE_TTL);
    if (!live.length) return "";
    return `<system-reminder>检测到本对话存在未完成任务存档变量：[${live.join(", ")}]。这是上次中断前用 var_save 保存的状态。若用户要求继续上次的长程任务：先用 var_load 恢复进度，再重新调用 page_snapshot 重建页面现场（刷新后所有元素编号失效），从断点继续，不要重头开始；任务全部完成后调用 var_clear 清理存档。</system-reminder>`;
  }
  // 全局键值存储（global_store 工具）：GM 存储，跨域名所有站点共享、无 TTL。
  // 定位与 var_save（同域名、按对话、7 天有效）和 memorize（文本记忆、注入上下文）互补——
  // 存「agent 跨页面/跨站点共享的结构化数据」：项目配置、用户偏好、页面 A 提取到页面 B 用的数据。
  const GM_GLOBAL_STORE = "wa_global_store";
  const GLOBAL_STORE_MAX_VAL = 128 * 1024; // 单键上限 128K 字符
  const GLOBAL_STORE_MAX_TOTAL = 2 * 1024 * 1024; // 总量上限 2M 字符，超出删最旧（保留当前键）
  function globalStoreLoad() {
    try {
      const s = GM_getValue(GM_GLOBAL_STORE, {});
      return s && typeof s === "object" ? s : {};
    } catch (e) {
      return {};
    }
  }
  function globalStoreSave(s) {
    try {
      GM_setValue(GM_GLOBAL_STORE, s);
      return true;
    } catch (e) {
      return false;
    }
  }
  // 跨页面通信（cross_page 工具）：GM 信箱，同脚本所有页面实例共享（跨域名）。
  // 结构 { [msgId]: { id, from, to, payload, ts, read[] } }——read 记录已读该消息的域名；
  // 投递规则：to === '*' 所有域可读；to === 具体域名仅该域可读。TTL 7 天 + 条数/总量配额。
  const GM_CROSS_MAILBOX = "wa_cross_mailbox";
  const GM_CROSS_HEARTBEAT = "wa_cross_heartbeat";
  const CROSS_MAILBOX_TTL = 7 * 24 * 3600 * 1000;
  const CROSS_MAILBOX_MAX = 100; // 最多 100 条
  const CROSS_MAILBOX_MAX_CHARS = 256 * 1024; // 总量 256K 字符
  const CROSS_PEER_TTL = 10 * 60 * 1000; // 心跳有效 10 分钟
  function crossMailboxLoad() {
    try {
      const b = GM_getValue(GM_CROSS_MAILBOX, {});
      return b && typeof b === "object" ? b : {};
    } catch (e) {
      return {};
    }
  }
  function crossMailboxSave(box) {
    try {
      GM_setValue(GM_CROSS_MAILBOX, box);
      return true;
    } catch (e) {
      return false;
    }
  }
  // 清理过期 + 配额（超 100 条 / 256K 删最旧）：已读消息优先删，未读尽量保留（避免误删待处理消息）
  function crossMailboxTrim(box) {
    const now = Date.now();
    for (const id of Object.keys(box)) {
      if (now - box[id].ts > CROSS_MAILBOX_TTL) delete box[id];
    }
    const charsOf = (id) => (box[id].payload || "").length;
    let chars = 0;
    for (const id of Object.keys(box)) chars += charsOf(id);
    const over = () => Object.keys(box).length > CROSS_MAILBOX_MAX || chars > CROSS_MAILBOX_MAX_CHARS;
    // 第一轮删已读（read.length>0）最旧；第二轮删未读最旧（保底防超限）
    for (let pass = 0; pass < 2 && over(); pass++) {
      const cands = Object.keys(box).filter((id) => (pass === 0 ? box[id].read.length > 0 : true));
      while (over() && cands.length) {
        cands.sort((a, b) => box[a].ts - box[b].ts);
        const oldest = cands.shift();
        chars -= charsOf(oldest);
        delete box[oldest];
      }
    }
  }
  function crossHeartbeatLoad() {
    try {
      const h = GM_getValue(GM_CROSS_HEARTBEAT, {});
      return h && typeof h === "object" ? h : {};
    } catch (e) {
      return {};
    }
  }
  function crossHeartbeatPing(hostname) {
    try {
      const beats = crossHeartbeatLoad();
      beats[hostname] = Date.now();
      GM_setValue(GM_CROSS_HEARTBEAT, beats);
    } catch (e) {}
  }
  // 当前域可读的未读消息（自动注入用）：匹配 to（* 或本域）且本域未读，最多 5 条最新
  function crossUnreadContext() {
    const hostname = location.hostname;
    const box = crossMailboxLoad();
    const ids = Object.keys(box)
      .filter((id) => (box[id].to === "*" || box[id].to === hostname) && !box[id].read.includes(hostname))
      .sort((a, b) => box[a].ts - box[b].ts)
      .slice(-5);
    if (!ids.length) return "";
    const lines = ids.map((id) => {
      const m = box[id];
      return `- 来自 ${m.from}：${m.payload}`;
    });
    return `<system-reminder>收到跨页面消息（发送给 ${hostname}，非用户输入）：\n${lines.join("\n")}\n处理后可调用 cross_page mark_read 标记已读，避免重复提示。</system-reminder>`;
  }
  function uid(prefix) {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  // 全部「原地 mutate」chatSettings/convData（挂 unsafeWindow.__waState 共享引用）
  // 全局字段（跨域名共享）→ GM；站点字段 → GM 内按 host 分区
  const GLOBAL_SETTING_KEYS = ["apiBase", "apiKey", "model", "xlateModel", "visionModel", "memoryRaw", "contextWindow", "showUsageStats", "maxTurns", "shortcutKey", "runJsEnabled", "domToolsEnabled", "globalToolsRaw", "fabPos", "panelPos", "panelSize", "hlColor", "noteColor", "customSystemPrompt", "hlEngine", "selTranslateKey", "selHighlightKey", "selNoteKey", "serverUrl", "driveAutoBackup"];
  function loadSettings() {
    const g = gmGet(GM_SETTINGS_KEY, {});
    Object.assign(
      chatSettings,
      DEFAULT_CHAT_SETTINGS,
      g
    );
    // 本站字段：统一存 GM（脚本级共享、按 host 区分）。首次访问该站时从旧 localStorage（升级前
    // per-origin 存储）迁移一次；此后完全以 GM 为准，确保 Drive 恢复的跨站全量不被 localStorage 旧值回填
    const host = location.host;
    const siteAll = loadSiteData();
    if (!Object.prototype.hasOwnProperty.call(siteAll, host)) {
      let oldTools = "", oldMemory = "", oldPrompt = "";
      try {
        oldTools = localStorage.getItem(LS_SITE_TOOLS) || "";
        oldMemory = localStorage.getItem(LS_SITE_MEMORY) || "";
        oldPrompt = localStorage.getItem(LS_SITE_CUSTOM_PROMPT) || "";
      } catch (e) {}
      // 旧数据全空则不建条目（无配置的站不占存储）；非空才迁移
      if (oldTools || oldMemory || oldPrompt) {
        siteAll[host] = { tools: oldTools, memory: oldMemory, customPrompt: oldPrompt };
        saveSiteData(siteAll);
      }
    }
    const curSite = siteAll[host] || {}; // 全空条目不存 → 可能无条目，防御读
    chatSettings.siteToolsRaw = curSite.tools || "";
    chatSettings.siteMemoryRaw = curSite.memory || "";
    chatSettings.siteCustomSystemPrompt = curSite.customPrompt || "";
    return chatSettings;
  }
  function saveSettings(s) {
    const patch = s && typeof s === "object" ? s : {};
    Object.assign(chatSettings, patch);
    if (Object.prototype.hasOwnProperty.call(patch, "driveAutoBackup") && !chatSettings.driveAutoBackup) {
      cancelDriveAutoBackup();
    }

    // 只写本次变化字段，并基于 GM 最新值合并，避免旧 Tab 用整份内存快照覆盖其他 Tab 的更新。
    const latestGlobals = gmGet(GM_SETTINGS_KEY, {});
    const globals = latestGlobals && typeof latestGlobals === "object" ? { ...latestGlobals } : {};
    let hasGlobalPatch = false;
    for (const k of GLOBAL_SETTING_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
      globals[k] = chatSettings[k];
      hasGlobalPatch = true;
    }
    if (hasGlobalPatch) gmSet(GM_SETTINGS_KEY, globals);

    const sitePatch = {};
    if (Object.prototype.hasOwnProperty.call(patch, "siteToolsRaw")) sitePatch.tools = chatSettings.siteToolsRaw || "";
    if (Object.prototype.hasOwnProperty.call(patch, "siteMemoryRaw")) sitePatch.memory = chatSettings.siteMemoryRaw || "";
    if (Object.prototype.hasOwnProperty.call(patch, "siteCustomSystemPrompt")) sitePatch.customPrompt = chatSettings.siteCustomSystemPrompt || "";
    if (Object.keys(sitePatch).length) patchSiteSettings(sitePatch);
  }

  let settingsSyncInstalled = false;
  function sameLayoutValue(a, b, firstKey, secondKey) {
    return Object.is(a, b) || !!(
      a && b &&
      Object.is(a[firstKey], b[firstKey]) &&
      Object.is(a[secondKey], b[secondKey])
    );
  }
  function applyRemoteSettingsToUi(previousSettings) {
    updateStatsBar();
    if (!sameLayoutValue(chatSettings.fabPos, previousSettings.fabPos, "x", "y")) applyFabPos();
    if (
      !sameLayoutValue(chatSettings.panelPos, previousSettings.panelPos, "x", "y") ||
      !sameLayoutValue(chatSettings.panelSize, previousSettings.panelSize, "w", "h")
    ) {
      positionPanel();
    }
    compileCustomTools();
    updateToolsBadge();
    const toolsDialog = document.getElementById("wa-tools-dialog");
    if (toolsDialog && toolsDialog.classList.contains("pc-open")) {
      renderToolsList();
      fillToolsConfig();
    }
    const modal = document.getElementById("pc-settings");
    if (modal && modal.classList.contains("pc-open")) {
      const preservedDraft = fillSettingsForm({ preserveFocused: true, previousSettings });
      refreshSettingsOverview();
      refreshServerStatusLine();
      refreshDriveStatusLine();
      if (preservedDraft) notify("其他标签页已更新配置；当前输入框草稿已保留", "info");
    }
  }
  function applySyncedGlobalSettings(newValue) {
    if (!newValue || typeof newValue !== "object") return false;
    const previousSettings = { ...chatSettings };
    const prevServerUrl = chatSettings.serverUrl;
    const prevEngine = chatSettings.hlEngine;
    let changed = false;
    for (const k of GLOBAL_SETTING_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(newValue, k) || Object.is(chatSettings[k], newValue[k])) continue;
      chatSettings[k] = newValue[k];
      changed = true;
    }
    if (!changed) return false;
    const serverUrlChanged = normalizeServerUrl(chatSettings.serverUrl) !== normalizeServerUrl(prevServerUrl);
    if (!chatSettings.driveAutoBackup) cancelDriveAutoBackup();
    if (serverUrlChanged) serverStatus = null;
    applyRemoteSettingsToUi(previousSettings);
    if (serverUrlChanged) probeServerHealth();
    if (chatSettings.hlEngine !== prevEngine) {
      clearAllHighlightVisual();
      renderAnnotations();
    }
    return true;
  }
  function applySyncedSiteSettings(allSites) {
    if (!allSites || typeof allSites !== "object") return false;
    const site = allSites[location.host] || {};
    const nextTools = site.tools || "";
    const nextMemory = site.memory || "";
    const nextPrompt = site.customPrompt || "";
    if (
      Object.is(chatSettings.siteToolsRaw, nextTools) &&
      Object.is(chatSettings.siteMemoryRaw, nextMemory) &&
      Object.is(chatSettings.siteCustomSystemPrompt, nextPrompt)
    ) {
      return false;
    }
    const previousSettings = { ...chatSettings };
    chatSettings.siteToolsRaw = nextTools;
    chatSettings.siteMemoryRaw = nextMemory;
    chatSettings.siteCustomSystemPrompt = nextPrompt;
    applyRemoteSettingsToUi(previousSettings);
    return true;
  }
  function installSettingsSync() {
    if (settingsSyncInstalled || typeof GM_addValueChangeListener !== "function") return false;
    settingsSyncInstalled = true;
    GM_addValueChangeListener(GM_SETTINGS_KEY, (_key, _oldValue, newValue, remote) => {
      if (remote) applySyncedGlobalSettings(newValue);
    });
    GM_addValueChangeListener(GM_SITE_DATA, (_key, _oldValue, newValue, remote) => {
      if (remote) applySyncedSiteSettings(newValue);
    });
    // listener 注册后立即对账，补上 loadSettings 与注册之间可能错过的其他 Tab 写入。
    // 先注册再读取：读取期间的新写入仍会由 listener 捕获，重复应用由 Object.is 幂等过滤。
    applySyncedGlobalSettings(gmGet(GM_SETTINGS_KEY, {}));
    applySyncedSiteSettings(loadSiteData());
    return true;
  }
  // create_file 的正文会同时出现在模型参数和工具结果中。会话持久化只需保留结果中的一份：
  // UI/下载/预览均从 result 重建；仅在两份正文完全相同时去重，避免迁移旧数据时误删唯一副本。
  function deduplicatePersistedFilePayloads(data = convData) {
    let changed = 0;
    for (const conv of Object.values((data && data.conversations) || {})) {
      for (const message of (conv && conv.messages) || []) {
        for (const tc of (message && message.toolCalls) || []) {
          if (tc.name !== "create_file" || typeof tc.arguments !== "string" || typeof tc.result !== "string") continue;
          let args;
          let result;
          try {
            args = JSON.parse(tc.arguments);
            result = JSON.parse(tc.result);
          } catch (e) {
            continue;
          }
          if (
            !args || typeof args !== "object" || Array.isArray(args) ||
            !result || !result.ok || !result.__file ||
            typeof args.content !== "string" || typeof result.content !== "string" ||
            args.content !== result.content
          ) {
            continue;
          }
          const contentChars = args.content.length;
          const { content, ...rest } = args;
          tc.arguments = JSON.stringify({ ...rest, contentStoredInResult: true, contentChars });
          changed++;
        }
      }
    }
    return changed;
  }
  function loadConversations() {
    let parsed = { currentId: null, conversations: {} };
    try {
      parsed = JSON.parse(localStorage.getItem(LS_CONVOS)) || parsed;
    } catch (e) {
      parsed = { currentId: null, conversations: {} };
    }
    Object.assign(convData, parsed);
    if (!convData.conversations) convData.conversations = {};
    if (deduplicatePersistedFilePayloads(convData)) {
      // 一次性迁移旧的双份正文；新值更小，直接覆写可立即释放配额。
      try {
        localStorage.setItem(LS_CONVOS, JSON.stringify(convData));
      } catch (e) {
        console.log(`deduplicate file payloads err: ${e.message}`);
      }
    }
    pruneConversations();
    return convData;
  }
  let lastConvQuotaWarnAt = 0; // 配额超限提示限频：60s 内不重复刷屏（配额满时每次保存都失败）
  const saveConversations = debounce(() => {
    try {
      deduplicatePersistedFilePayloads(convData);
      localStorage.setItem(LS_CONVOS, JSON.stringify(convData));
    } catch (e) {
      console.log(`saveConversations err: ${e.message}`);
      // localStorage 配额超限（QuotaExceededError）：会话未写入浏览器存储，刷新可能回退。
      // Server 落盘 / Drive 备份用内存 convData、照常执行，不受影响。提示只做告知、不阻塞。
      if (/quota|exceeded/i.test(String((e && e.message) || "")) || (e && e.name === "QuotaExceededError")) {
        const now = Date.now();
        if (now - lastConvQuotaWarnAt > 60000) {
          lastConvQuotaWarnAt = now;
          notify(
            "⚠️ 浏览器本地存储已满，最新会话未能保存到浏览器（刷新可能回退）。若已配置 Server，数据仍完整落盘不受影响；建议清理旧会话或配置 Server 持久化。",
            "warn"
          );
        }
      }
    }
    syncConversationsToServer(); // server 已连接时自动全量落盘（独立 2s debounce，见 server 区定义）
    maybeScheduleAutoBackup(); // Drive 自动备份（开启且已连接时，会话变更后延迟上传）
  }, 300);
  // 刷新/关闭前同步 flush：saveConversations 是 300ms debounce，直接刷新会丢失最近 300ms 的会话改动
  // （新建会话 / agent 结束 / 自动命名 / fork 等都经此 debounce——「刷新后会话消失」的根因）。
  // transfer 流程已单独同步写盘，此处补通用兜底
  function flushConversationsOnUnload() {
    try {
      saveConversations.flush(); // localStorage 立即落盘
    } catch (e) {}
    try {
      syncConversationsToServer.flush(); // server 落盘也同步 flush（best-effort：GM 请求可能未完成即卸载）
    } catch (e) {}
  }
  window.addEventListener("pagehide", flushConversationsOnUnload);
  window.addEventListener("beforeunload", flushConversationsOnUnload);
  // 单点同步激活指针：activeConvId（运行时）与 convData.currentId（持久化镜像）必须成对更新
  function setActiveConv(id) {
    activeConvId = id;
    convData.currentId = id;
  }
  function currentConv() {
    if (!convData.currentId || !convData.conversations[convData.currentId]) {
      setActiveConv(uid("c_"));
      convData.conversations[convData.currentId] = {
        id: convData.currentId,
        title: "新对话",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messages: [],
      };
      saveConversations();
    }
    return convData.conversations[convData.currentId];
  }
  // 超过上限被 prune 删除的会话提示：loadConversations 阶段（刷新加载）UI 未挂载，暂存到 bootChat 挂载后补发
  let pendingPruneNotice = null;
  function pruneConversations() {
    // updatedAt 缺失的会话（undefined）会让升序比较返回 NaN、排序不稳定 → 可能误删新会话；
    // `|| 0` 兜底：缺失视为最旧（先删），保证排序确定
    const ids = Object.keys(convData.conversations).sort(
      (a, b) => (convData.conversations[a].updatedAt || 0) - (convData.conversations[b].updatedAt || 0)
    );
    const removed = [];
    while (ids.length > MAX_CONVERSATIONS) {
      const id = ids.shift();
      const c = convData.conversations[id];
      removed.push(c && c.title ? c.title : id);
      delete convData.conversations[id];
      convStates.delete(id); // 同步清理运行状态
      snapshotCaches.delete(id);
      const host = document.getElementById("pc-msgs-content");
      if (host) {
        const sub = host.querySelector('.pc-msgs-session[data-conv="' + id + '"]');
        if (sub) sub.remove();
      }
    }
    // 静默删除会让人困惑（「会话莫名消失」）——删除后明确提示删了谁
    if (removed.length) {
      const list = removed.slice(0, 3).join("、") + (removed.length > 3 ? ` 等 ${removed.length} 个` : "");
      const msg = `会话数超过上限（${MAX_CONVERSATIONS}），已按最后活动时间删除最旧的：${list}`;
      if (document.getElementById("webassist-root")) notify(msg, "warn");
      else pendingPruneNotice = msg; // UI 未挂载（刷新加载阶段），bootChat 挂载后提示
    }
  }

  // ---------- C. DOM 快照引擎（参考 page-agent 元素定位策略） ----------
  // per-session 快照索引：并发 page_snapshot 各存各的（Map<convId, Element[]>），
  // 工具按执行会话取——避免 A 会话按 idx 操作到 B 会话快照的元素
  const snapshotCaches = new Map(); // convId -> Element[]
  function getSnapshotCache(convId) {
    return snapshotCaches.get(convId || "none") || [];
  }
  function truncateText(s, n) {
    s = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n) + "…" : s;
  }
  // 取首句摘要：按句末标点切第一句（中文/英文），超长再截断。思考默认只显示一句，点击展开全文
  function firstSentence(s, n = 90) {
    s = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
    if (!s) return "";
    const m = s.match(/^[^。！？!?；;]+[。！？!?；;]?/);
    const first = m ? m[0] : s;
    return first.length > n ? first.slice(0, n) + "…" : first;
  }
  function isVisible(el) {
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden" || s.opacity === "0") return false;
    // 语义不可交互/隐藏（对齐 page-agent 排除集）：disabled 控件点击无效、aria-disabled 同；
    // readOnly 输入不可编辑；aria-hidden 子树对用户隐藏；inert 子树整体不可交互；fieldset[disabled] 使表单控件失效
    if (el.disabled || el.getAttribute("aria-disabled") === "true") return false;
    if (el.readOnly) return false;
    if (el.closest && el.closest('[aria-hidden="true"], [inert], fieldset[disabled]')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 && r.height < 2) return false;
    return true;
  }
  // 生成尽量简短且唯一的 selector：id > data-testid > 标签路径（≤4 层）
  function uniqueSelector(el) {
    if (el.id) return "#" + CSS.escape(el.id);
    const testid = el.getAttribute("data-testid");
    if (testid) return `[data-testid="${CSS.escape(testid)}"]`;
    const parts = [];
    let cur = el;
    while (cur && cur !== document.documentElement && parts.length < 4) {
      if (cur.id) {
        parts.unshift("#" + CSS.escape(cur.id));
        break;
      }
      const parent = cur.parentElement;
      if (parent) {
        const tag = cur.tagName.toLowerCase();
        const siblings = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(cur) + 1})` : tag);
      } else {
        parts.unshift(cur.tagName.toLowerCase());
      }
      cur = parent;
    }
    return parts.join(" > ");
  }
  // 嵌套可交互元素是否独立收录：纯语义容器（span[role] 包在 button 内）不算独立；
  // 真表单控件/链接/带显式交互属性（contenteditable/data-testid/onclick）才算（对齐 page-agent isElementDistinctInteraction 精简版）
  function isDistinctInteractive(el) {
    const tag = el.tagName.toLowerCase();
    if (["a", "button", "input", "select", "textarea", "summary", "details", "label"].includes(tag)) return true;
    if (el.getAttribute("contenteditable") === "true" || el.isContentEditable) return true;
    if (el.getAttribute("data-testid")) return true;
    if (el.getAttribute("onclick")) return true;
    return false;
  }
  // 收集可交互元素并编号（idx 从 1 开始，DOM 文档顺序）
  function collectInteractiveElements() {
    const els = [];
    const seen = new Set(); // 已收录元素，嵌套去重用（对齐 page-agent：父已收录时子元素仅独立交互才编号）
    const root = document.body || document.documentElement;
    const candidates = root.querySelectorAll(
      'a[href], button, input:not([type="hidden"]), textarea, select, summary, [contenteditable], [onclick], [tabindex], [aria-haspopup], [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="tab"], [role="checkbox"], [role="radio"], [role="combobox"], [role="searchbox"], [role="slider"], [role="switch"]'
    );
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      // 排除助手自身 UI（root/toasts 子树：面板/浮条/inline 卡片/通知容器），避免自身 UI 混入快照。
      // 真实挂载在 html 下 body 查询天然不含，显式过滤是纵深防御（UI 临时挂 body/未来改挂载点时仍排除）
      if (el.closest && el.closest("#webassist-root, #webassist-toasts")) continue;
      // 嵌套去重：祖先中已有被收录的可交互元素，且自身非独立交互 → 跳过（避免 <button><span role="button"> 双编号）
      let anc = el.parentElement;
      let nested = false;
      while (anc && anc !== root) {
        if (seen.has(anc)) {
          nested = true;
          break;
        }
        anc = anc.parentElement;
      }
      if (nested && !isDistinctInteractive(el)) continue;
      seen.add(el);
      const tag = el.tagName.toLowerCase();
      // 敏感字段脱敏：password 的 value 不进入快照（type=password 时仅标注类型，防密码/凭据泄露给 LLM）
      const isPwd = (el.getAttribute("type") || "").toLowerCase() === "password";
      const text = truncateText(el.innerText || (isPwd ? "" : el.value) || el.getAttribute("aria-label") || "", 40);
      const placeholder = el.getAttribute("placeholder") || "";
      const href = tag === "a" && el.href ? el.href : "";
      els.push({
        idx: els.length + 1,
        tag,
        text,
        ariaLabel: el.getAttribute("aria-label") || "",
        role: el.getAttribute("role") || "",
        placeholder,
        href,
        name: el.getAttribute("name") || "",
        type: el.getAttribute("type") || "",
        // checkbox/radio/switch 勾选状态（快照直显，供 agent 判断是否需要 check_element）
        checked: tag === "input" &&
          ((el.getAttribute("type") || "").toLowerCase() === "checkbox" ||
            (el.getAttribute("type") || "").toLowerCase() === "radio")
          ? !!el.checked
          : ["checkbox", "radio", "switch"].includes(el.getAttribute("role") || "")
            ? String(el.getAttribute("aria-checked") || "") === "true"
            : null,
        // select 当前选中项文本（快照直显当前值，供 agent 判断是否需切换）
        current: tag === "select" ? (Array.from(el.options).find((o) => o.selected)?.text || "") : "",
        // select 附带可选值（前 8 个），供 agent 直接选用（对齐 page-agent 文本拼接包含 option）
        options: tag === "select" ? Array.from(el.options).slice(0, 8).map((o) => o.text || o.value).join(" / ") : "",
        selector: uniqueSelector(el),
        el,
      });
    }
    snapshotCaches.set(ctxConvId() || activeConvId || "none", els);
    return els;
  }
  function formatElement(d) {
    const label = d.text || d.ariaLabel || d.placeholder || d.name;
    let line = `[${d.idx}] ${d.tag}`;
    if (label) line += ` "${label}"`;
    if (d.placeholder) line += ` (placeholder=${d.placeholder})`;
    if (d.role) line += ` (role=${d.role})`;
    if (d.current) line += ` (当前: ${truncateText(d.current, 30)})`;
    if (d.options) line += ` (可选: ${truncateText(d.options, 60)})`;
    if (d.checked != null) line += d.checked ? " (已勾选)" : " (未勾选)";
    if (d.href) line += ` → ${truncateText(d.href, 60)}`;
    if (d.type && ["text", "search", "email", "password", "number", "checkbox", "radio"].includes(d.type)) {
      line += ` (${d.type})`;
    }
    return line;
  }
  // 正文文本：textContent（非 innerText）只含文本节点、天然排除 input/textarea 的 value（密码等不泄露）；
  // 并显式剥离 web-assist 自身 UI 子树（root/toasts）。真实挂载在 html 下 body.textContent 天然不含，
  // 剥离是纵深防御（覆盖 UI 临时挂 body / 测试场景 / 未来改挂载点）
  function bodyTextExcludingWa() {
    if (!document.body) return "";
    try {
      const clone = document.body.cloneNode(true);
      for (const n of Array.from(clone.querySelectorAll("#webassist-root, #webassist-toasts"))) n.remove();
      return clone.textContent || "";
    } catch (e) {
      return document.body.textContent || "";
    }
  }
  function getPageSnapshot() {
    const els = collectInteractiveElements();
    const lines = [];
    for (const d of els.slice(0, MAX_SNAPSHOT_ELEMENTS)) lines.push(formatElement(d));
    if (els.length > MAX_SNAPSHOT_ELEMENTS) {
      lines.push(`…还有 ${els.length - MAX_SNAPSHOT_ELEMENTS} 个可交互元素未列出`);
    }
    const bodyText = truncateText(bodyTextExcludingWa(), PAGE_TEXT_CAP);
    return {
      ok: true,
      url: location.href,
      title: document.title,
      element_count: els.length,
      elements: lines.join("\n"),
      page_text: bodyText,
    };
  }
  function elByIdx(idx) {
    const i = parseInt(idx, 10);
    if (!i || i < 1) return null;
    const els = getSnapshotCache(ctxConvId() || activeConvId);
    return els[i - 1] ? els[i - 1].el : null;
  }
  function aliveError() {
    return { ok: false, error: "元素已不在页面中（页面可能已变化），请先调用 page_snapshot 重新获取" };
  }

  // ---------- 页面操作事件引擎（对齐 page-agent / user-event / puppeteer USKeyboardLayout 精简版） ----------
  // modifiers 数组（["shift","ctrl","alt","meta"]）→ 事件 init 布尔标志
  function keyFlagsFor(modifiers) {
    const flags = {};
    for (const mn of Array.isArray(modifiers) ? modifiers : []) {
      const m = String(mn).toLowerCase();
      if (m === "shift") flags.shiftKey = true;
      else if (m === "ctrl" || m === "control") flags.ctrlKey = true;
      else if (m === "alt") flags.altKey = true;
      else if (m === "meta" || m === "cmd" || m === "command") flags.metaKey = true;
    }
    return flags;
  }
  // 特殊键 → {key, code, keyCode}。keyCode 缺失时 Vue2 按键修饰符（@keyup.enter 按 keyCode 匹配）、
  // 读 keyCode/code 的组件会忽略事件；可打印字符由 keySpecFor 推导（KeyA/Digit1…）。
  const KEY_SPEC = {
    Enter: { key: "Enter", code: "Enter", keyCode: 13 },
    Escape: { key: "Escape", code: "Escape", keyCode: 27 },
    Tab: { key: "Tab", code: "Tab", keyCode: 9 },
    Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
    Delete: { key: "Delete", code: "Delete", keyCode: 46 },
    ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
    ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
    ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
    ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
    " ": { key: " ", code: "Space", keyCode: 32 },
    Home: { key: "Home", code: "Home", keyCode: 36 },
    End: { key: "End", code: "End", keyCode: 35 },
    PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
    PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
    Shift: { key: "Shift", code: "ShiftLeft", keyCode: 16 },
    Control: { key: "Control", code: "ControlLeft", keyCode: 17 },
    Alt: { key: "Alt", code: "AltLeft", keyCode: 18 },
    Meta: { key: "Meta", code: "MetaLeft", keyCode: 91 },
  };
  // key → 完整 KeyboardEventInit（key/code/keyCode/which/location）
  function keySpecFor(k) {
    if (k.length === 1) {
      const c = k.toUpperCase();
      const code = /[A-Z]/.test(c) ? `Key${c}` : /[0-9]/.test(k) ? `Digit${k}` : "";
      return { key: k, code, keyCode: c.charCodeAt(0), which: c.charCodeAt(0), location: 0 };
    }
    const f = k.match(/^F([1-9]|1[0-2])$/);
    if (f) {
      const kc = 111 + parseInt(f[1], 10);
      return { key: k, code: k, keyCode: kc, which: kc, location: 0 };
    }
    const s = KEY_SPEC[k] || {};
    return { key: k, code: s.code || "", keyCode: s.keyCode || 0, which: s.keyCode || 0, location: 0 };
  }
  // 派发完整鼠标/指针事件序列（对齐 page-agent clickElement / user-event pointer）：
  //   left 单击: pointerdown→mousedown→pointerup→mouseup→click
  //   left 双击: 上述序列 + click(detail:2)→dblclick
  //   right    : pointerdown→mousedown(b=2)→pointerup→mouseup(b=2)→contextmenu(b=2)（真实右键无 click）
  //   middle   : mousedown(b=1)→mouseup(b=1)→auxclick(b=1)
  // opts = { button: 0|1|2, clickCount, modifiers: keyFlagsFor 结果, cx, cy }
  // 构造 UI 事件：优先用元素所属 realm 的构造器 + view（iframe 内元素避免跨 realm 报
  // "Failed to convert value to 'Window'"）；极端场景 view 转换仍失败时去掉 view 兜底。
  function makeUiEvent(Ctor, type, init) {
    try {
      return new Ctor(type, init);
    } catch (e) {
      if (init && "view" in init && /Failed to convert value to 'Window'/.test(String(e.message))) {
        const { view, ...rest } = init;
        return new Ctor(type, rest);
      }
      throw e;
    }
  }
  function dispatchMouseSequence(el, opts = {}) {
    const win = (el && el.ownerDocument && el.ownerDocument.defaultView) || window;
    const MouseCtor = win.MouseEvent || MouseEvent;
    const PointerCtor = win.PointerEvent || PointerEvent;
    const button = opts.button || 0;
    const clickCount = Math.min(Math.max(parseInt(opts.clickCount, 10) || 1, 1), 3);
    const m = opts.modifiers || {};
    const base = {
      bubbles: true, cancelable: true, view: win,
      clientX: opts.cx != null ? opts.cx : 0, clientY: opts.cy != null ? opts.cy : 0,
      button, detail: clickCount,
      shiftKey: !!m.shiftKey, ctrlKey: !!m.ctrlKey, altKey: !!m.altKey, metaKey: !!m.metaKey,
    };
    const mouse = (type, over) => el.dispatchEvent(makeUiEvent(MouseCtor, type, over ? { ...base, ...over } : base));
    const pointer = (type, over) => el.dispatchEvent(makeUiEvent(PointerCtor, type, { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true, ...(over || {}) }));
    // button 属性值 ≠ buttons 位掩码：button 0=left/1=middle/2=right；buttons 位 1=left/2=right/4=middle
    const down = { buttons: [1, 4, 2][button] || 1 }; // 按下时 buttons（真实浏览器语义）
    const up = { buttons: 0 };
    if (button === 2) {
      pointer("pointerdown", down); mouse("mousedown", down);
      pointer("pointerup", up); mouse("mouseup", up);
      mouse("contextmenu", up);
    } else if (button === 1) {
      pointer("pointerdown", down); mouse("mousedown", down);
      pointer("pointerup", up); mouse("mouseup", up);
      mouse("auxclick", up);
    } else {
      pointer("pointerdown", down); mouse("mousedown", down);
      pointer("pointerup", up); mouse("mouseup", up);
      mouse("click", clickCount > 1 ? { detail: clickCount } : up);
      if (clickCount > 1) {
        mouse("dblclick", { detail: clickCount });
        if (clickCount > 2) mouse("click", { detail: clickCount });
      }
    }
  }

  // 同源 SPA 软导航：页面上存在指向同一 URL 的 <a> 时合成点击，让框架拦截走 pushState（无刷新）。
  // 普通链接的默认动作可能整页导航，因此只能在用户已确认后调用本函数。
  // 无匹配链接 / 点击被页面阻止且 URL 未变化 → 返回失败，调用方回退整页刷新。
  // 关键不变量：整页跳转会销毁脚本进程，await 后代码能执行 → 说明未刷新，此时 URL 变化必为软导航。
  async function trySpaNavigate(targetUrl) {
    const targetHref = targetUrl.href;
    const links = Array.from(document.querySelectorAll("a[href]"));
    const match = links.find((a) => {
      if (a.hasAttribute("download")) return false;
      const t = (a.getAttribute("target") || "").trim().toLowerCase();
      if (t && t !== "_self") return false;
      try {
        return new URL(a.href, location.href).href === targetHref;
      } catch (e) {
        return false;
      }
    });
    if (!match || !document.contains(match)) return { ok: false };
    try {
      match.scrollIntoView({ block: "center" });
    } catch (e) {}
    const before = location.href;
    const r = match.getBoundingClientRect();
    dispatchMouseSequence(match, {
      button: 0,
      clickCount: 1,
      cx: r.left + r.width / 2,
      cy: r.top + r.height / 2,
    });
    await new Promise((res) => setTimeout(res, 800));
    if (location.href !== before) {
      return {
        ok: true,
        message:
          location.href === targetHref
            ? "已通过点击页面内对应链接完成跳转（SPA 软导航，无刷新）"
            : `页面已软导航到 ${location.href.slice(0, 120)}`,
      };
    }
    return { ok: false };
  }

  // ---------- C2. 页面选中内容（用户选中元素/文字 → LLM 上下文） ----------
  // 选中即用户关注点：持续有效，直到用户清除（状态栏 ✕）或重新选中
  function getCurrentSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return null;
    const text = String(sel.toString() || "").replace(/\s+/g, " ").trim();
    if (!text) return null;
    let node = sel.anchorNode;
    if (node && node.nodeType === 3) node = node.parentElement; // 文本节点 → 元素
    // 排除助手自身 UI（面板/输入框/消息）内的选中，避免把面板文字注入 LLM 上下文
    if (node && node.closest && node.closest("#webassist-root")) return null;
    let elInfo = null;
    if (node && node.nodeType === 1) {
      elInfo = {
        tag: node.tagName.toLowerCase(),
        text: truncateText(node.innerText || node.textContent || "", 80),
      };
    }
    return { text: truncateText(text, 500), elInfo, ts: Date.now() };
  }
  function getActiveSelection() {
    return pageSelection;
  }
  // 同步捕获当前选区（含 Range 快照）：点击按钮/浮条会导致选中 collapse，selectionchange 的
  // 200ms debounce 尚未更新快照时，从这里同步取（与 selectionchange 的异步捕获互补）
  function captureSelectionNow() {
    const s = window.getSelection();
    if (!s || s.isCollapsed || !s.rangeCount) return null;
    const text = String(s.toString() || "").replace(/\s+/g, " ").trim();
    if (!text) return null;
    let node = s.anchorNode;
    if (node && node.nodeType === 3) node = node.parentElement;
    if (node && node.closest && node.closest("#webassist-root")) return null;
    let elInfo = null;
    if (node && node.nodeType === 1) {
      elInfo = {
        tag: node.tagName.toLowerCase(),
        text: truncateText(node.innerText || node.textContent || "", 80),
      };
    }
    const sel = { text: truncateText(text, 500), elInfo, ts: Date.now() };
    try {
      sel.range = s.getRangeAt(0).cloneRange();
    } catch (e) {}
    return sel;
  }
  // 取当前有效选中：pageSelection 快照优先，缺失/过期时同步从实时选区捕获并回填快照
  function getEffectiveSelection() {
    let sel = getActiveSelection();
    if (!sel || !sel.range) sel = captureSelectionNow();
    if (sel) pageSelection = sel;
    return sel;
  }
  function updateSelectionBar() {
    const bar = document.getElementById("pc-selection");
    if (!bar) return;
    const sel = getActiveSelection();
    if (!sel) {
      bar.style.display = "none";
      return;
    }
    bar.style.display = "flex";
    const t = bar.querySelector(".pc-selection-text");
    if (t) t.textContent = `已选中：${sel.text}`;
  }

  // 内置工具（页面操作 / 联网搜索 / 子代理）
  const TOOL_DEFS_BASE = [
    {
      type: "function",
      function: {
        name: "page_snapshot",
        description:
          "获取当前页面的快照：页面 URL/标题、可交互元素编号列表（[1] button \"xx\"）、页面正文摘要。操作任何元素前先调用它拿到编号。",
        parameters: { type: "object", properties: {}, required: [] },
      },
    },
    {
      type: "function",
      function: {
        name: "click_element",
        description:
          "点击快照中指定编号的元素（idx）。支持左键单击（默认）、右键（触发页面 contextmenu，打开右键菜单）、双击（dblclick）、组合键点击（modifiers 如 Ctrl+点击）。若页面已变化导致元素失效，会返回提示并应重新获取快照。同页 #锚点链接可直接执行；其余 a[href] 链接即使同源或位于 SPA，也可能触发整页导航，需先向用户说明目标与影响并以 confirmed:true 调用。",
        parameters: {
          type: "object",
          properties: {
            idx: { type: "integer", description: "快照中的元素编号" },
            button: { type: "string", enum: ["left", "right", "middle"], description: "鼠标键，缺省 left；right 触发 contextmenu 右键菜单" },
            clickCount: { type: "integer", description: "点击次数，1=单击（默认）、2=双击" },
            modifiers: { type: "array", items: { type: "string", enum: ["shift", "ctrl", "alt", "meta"] }, description: "组合修饰键，如 [\"ctrl\"] 表示 Ctrl+点击" },
            confirmed: { type: "boolean", description: "点击非同页 #锚点链接时用户确认为 true" },
          },
          required: ["idx"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "input_text",
        description: "向快照中指定编号的输入框/文本框设置文本，并触发 input/change 事件。",
        parameters: {
          type: "object",
          properties: {
            idx: { type: "integer", description: "快照中的元素编号" },
            text: { type: "string", description: "要输入的文本" },
          },
          required: ["idx", "text"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "press_key",
        description:
          "在指定元素（或当前聚焦元素，idx 可省略）上按下一个键：Enter/Escape/Tab/Backspace/Delete/ArrowUp/ArrowDown/ArrowLeft/ArrowRight/Space/Home/End/PageUp/PageDown/Shift/Control/Alt/Meta/F1-F12 或任意字符。事件带完整 key/code/keyCode 属性（Vue @keyup.enter 等按键修饰符依赖），可用 modifiers 组合（如 modifiers:[\"ctrl\"] + key:\"Enter\" 触发 Ctrl+Enter）。",
        parameters: {
          type: "object",
          properties: {
            key: { type: "string", description: "按键名，如 Enter" },
            idx: { type: "integer", description: "可选，指定元素编号，缺省用当前聚焦元素" },
            modifiers: { type: "array", items: { type: "string", enum: ["shift", "ctrl", "alt", "meta"] }, description: "组合修饰键，如 [\"ctrl\"] 表示 Ctrl+Enter" },
          },
          required: ["key"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "select_option",
        description: "在下拉框（select）中选择选项（按 value 或显示文本匹配），触发 change 事件（React 受控 select 与 Vue v-model 均兼容）。",
        parameters: {
          type: "object",
          properties: {
            idx: { type: "integer", description: "快照中的元素编号" },
            value: { type: "string", description: "选项的 value 或显示文本" },
          },
          required: ["idx", "value"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "hover_element",
        description: "悬停到快照中指定编号的元素上（触发 pointerover/mouseover 完整悬停序列），用于展开下拉菜单、查看 tooltip 等。",
        parameters: {
          type: "object",
          properties: { idx: { type: "integer", description: "快照中的元素编号" } },
          required: ["idx"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "check_element",
        description:
          "选中/取消勾选复选框、单选按钮或开关（checkbox/radio/switch）。通过完整点击序列触发（React/Vue 受控组件的 onChange 由 click 触发，直接改 checked 不生效）；checked 指定目标状态时若已符合则跳过。",
        parameters: {
          type: "object",
          properties: {
            idx: { type: "integer", description: "快照中的元素编号" },
            checked: { type: "boolean", description: "可选，期望状态：true 勾选 / false 取消勾选；缺省则切换当前状态" },
          },
          required: ["idx"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "drag_element",
        description:
          "把快照中指定编号的元素（from_idx）拖拽到目标元素（to_idx）或偏移位置（dx/dy）。mode 缺省 html5（HTML5 拖放，拖拽排序/文件拖放场景，源元素需 draggable 或已有 drag 处理）；mode=\"mouse\" 用鼠标轨迹拖拽（mousedown→mousemove→mouseup），用于 sortable.js 等不响应 HTML5 DnD 的库。",
        parameters: {
          type: "object",
          properties: {
            from_idx: { type: "integer", description: "被拖拽元素编号" },
            to_idx: { type: "integer", description: "可选，目标元素编号（drop/释放位置）" },
            dx: { type: "integer", description: "可选，横向偏移像素（未给 to_idx 时按偏移算释放点）" },
            dy: { type: "integer", description: "可选，纵向偏移像素" },
            mode: { type: "string", enum: ["html5", "mouse"], description: "拖拽模式，缺省 html5" },
          },
          required: ["from_idx"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "upload_files",
        description:
          "向快照中指定编号的 input[type=file]（可能隐藏在 label 中）注入文件并触发 change 事件（对齐 Playwright setInputFiles 的内存文件方式）。files 每项 {name, content}，content 为文本内容（JSON/CSV/TXT 等）；不传 content 时创建空文件。",
        parameters: {
          type: "object",
          properties: {
            idx: { type: "integer", description: "快照中的元素编号（input[type=file] 或其 label）" },
            files: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string", description: "文件名（含扩展名）" },
                  content: { type: "string", description: "可选，文本内容" },
                },
                required: ["name"],
              },
              description: "要注入的文件列表",
            },
          },
          required: ["idx", "files"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "scroll",
        description: "滚动页面：up/down 滚动一屏的 80%，top/bottom 到顶部/底部。",
        parameters: {
          type: "object",
          properties: { direction: { type: "string", enum: ["up", "down", "top", "bottom"], description: "滚动方向" } },
          required: ["direction"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "get_element_text",
        description: "读取快照中指定编号元素的文本内容（截断到 2000 字符）。",
        parameters: {
          type: "object",
          properties: { idx: { type: "integer", description: "快照中的元素编号" } },
          required: ["idx"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "get_page_text",
        description: "读取整页可见文本（截断到 3000 字符）。",
        parameters: { type: "object", properties: {}, required: [] },
      },
    },
    {
      type: "function",
      function: {
        name: "wait",
        description: "等待指定毫秒（页面异步加载/动画时使用），最大 60 秒。",
        parameters: {
          type: "object",
          properties: { ms: { type: "integer", description: "毫秒数" } },
          required: ["ms"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "navigate",
        description:
          "跳转到指定 URL。同页锚点导航（#…）不刷新页面可直接执行；其余导航都需用户确认后以 confirmed:true 调用。确认后，同源目标会先尝试 SPA 软导航（自动点击页面内指向该 URL 的链接，框架拦截走 pushState 无刷新）；无对应链接、软导航未生效或目标跨源时会整页刷新，重置 Agent 运行状态（对话记录与页面标注已持久化）。能用页面自己的导航 UI（点击链接/按钮）完成的优先于本工具。",
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", description: "完整 URL 或相对路径" },
            confirmed: { type: "boolean", description: "非 # 锚点导航时用户确认为 true" },
          },
          required: ["url"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "go_back",
        description:
          "浏览器历史返回。若历史中是跨页记录会整页刷新（Agent 运行状态重置，对话记录与标注已持久化）——调用前先向用户说明，用户确认后以 confirmed:true 调用。",
        parameters: {
          type: "object",
          properties: { confirmed: { type: "boolean", description: "用户确认为 true" } },
          required: ["confirmed"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "annotate",
        description:
          "在页面文本上打阅读标注：type=highlight 高亮 / type=note 高亮+注释；text 为页面原文（可先用 get_page_text 获取正文再准确引用）。color 可选 yellow/green/blue/pink，缺省用设置中的默认高亮色（默认柔黄）。标注按域名持久化，刷新/重开页面自动恢复。属改动页面强操作：先向用户说明要标注的文本与颜色，用户确认后以 confirmed:true 调用。",
        parameters: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["highlight", "note"], description: "标注类型，缺省 highlight" },
            text: { type: "string", description: "要标注的页面原文" },
            color: { type: "string", enum: ["yellow", "green", "blue", "pink"], description: "高亮颜色，缺省 yellow" },
            note: { type: "string", description: "注释内容（type=note 时）" },
            confirmed: { type: "boolean", description: "用户确认为 true" },
          },
          required: ["text", "confirmed"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "manage_annotations",
        description:
          "管理本页阅读标注：list 列出全部（id/类型/文本摘要/颜色/是否含注释）；update 编辑（newNote 改注释 / newColor 改颜色）；delete 按 id 删除。update/delete 为写操作，需用户确认后以 confirmed:true 调用。",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["list", "update", "delete"], description: "操作类型" },
            id: { type: "string", description: "update/delete 时必填（list 返回的 id）" },
            newNote: { type: "string", description: "update 时的新注释文本（可选）" },
            newColor: { type: "string", enum: ["yellow", "green", "blue", "pink"], description: "update 时的新颜色（可选）" },
            confirmed: { type: "boolean", description: "update/delete 时用户确认为 true" },
          },
          required: ["action"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "web_search",
        description:
          "联网搜索（anysearch）：返回标题/链接/摘要列表。可指定 domain（finance/security/academic/news 等）、content_types（news/video/image）、freshness（day/week/month）。用于回答实时问题或页面之外的信息。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "搜索关键词" },
            max_results: { type: "integer", description: "返回条数，默认 5，最大 10" },
            domain: { type: "string", description: "可选垂直领域：finance/security/academic/news 等" },
            content_types: { type: "string", description: "可选，逗号分隔：news/video/image" },
            freshness: { type: "string", description: "可选：day/week/month" },
          },
          required: ["query"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "web_extract",
        description:
          "服务端提取网页正文为 Markdown（anysearch extract：可读性提取，去导航/页脚噪音，保留标题/表格/代码）。用于细读 web_search 命中的页面，比 fetch_url 更干净。仅支持 http/https HTML 页，最多 50000 字符；无法抓取时用 fetch_url 兜底。",
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", description: "要提取正文的完整 http/https 链接" },
            max_chars: { type: "integer", description: "返回内容最大字符数，默认 20000，最大 50000" },
          },
          required: ["url"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "fetch_url",
        description:
          "抓取指定 http/https 网页的正文文本（油猴 GM_xmlhttpRequest 绕过 CORS），用于阅读 web_search 结果的具体页面内容。",
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", description: "完整 http/https 链接" },
            max_chars: { type: "integer", description: "返回正文最大字符数，默认 8000" },
          },
          required: ["url"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "spawn_sub_agent",
        description:
          "启动一个只读子代理独立完成研究/分析类子任务（工具集：页面快照/读文本/滚动/等待/联网搜索/抓网页），运行结束后返回结论摘要。适合深度调研、多链接抓取对比、长文分析总结等耗时任务——子代理内部工具轮次不计入主对话轮数。子代理不能操作页面（点击/输入等不可用）、不能派生子代理。请把 task 写清楚：目标 + 要回答的问题 + 输出要求（只返回结论摘要，不粘贴原始内容）。",
        parameters: {
          type: "object",
          properties: {
            task: { type: "string", description: "子任务描述：目标、要回答的问题、输出要求" },
            max_rounds: { type: "integer", description: "子代理内部工具轮数上限，默认 10，最大 20" },
          },
          required: ["task"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "network_log",
        description:
          "查看最近记录的页面网络请求、用户点击与 DOM 变化（LRU 保留最近 1000 条 / ~4MB 估算）。每条含：时间/类型(fetch/xhr/ws/sse/click/dom)/方法/URL/**请求头**/状态码/请求体摘要/响应摘要(至多 2000 字符)/点击元素信息(tag/文本/id/class/selector)/DOM 变化摘要。用途：结合 page_snapshot 的页面内容，重建「用户操作(点击)→API 请求→DOM 更新」链路，推断页面功能与底层 API，并可完整复刻请求（URL+方法+请求头+请求体）。注意：请求头可能含登录鉴权信息（如 authorization/token），mask=true 可对这些值打码；日志仅本地留存。仅记录 hook 注入后发生的请求与用户真实点击（isTrusted）；LLM 自身的请求与 GM_xmlhttpRequest 不记录。ws/sse 记录 open/消息/error（ws 另有 close）；fetch 响应 content-length>5MB 时只记 note 不读响应体。type 可过滤 fetch/xhr/ws/sse/click/dom；clear=true 清空。",
        parameters: {
          type: "object",
          properties: {
            limit: { type: "integer", description: "返回条数，默认 30，最大 100" },
            type: { type: "string", enum: ["fetch", "xhr", "ws", "sse", "click", "dom"], description: "按类型过滤，缺省全部" },
            mask: { type: "boolean", description: "true 时对 authorization/cookie/token 等敏感头打码，默认 false 完整返回" },
            clear: { type: "boolean", description: "true 时清空日志并返回被清条数" },
          },
          required: [],
        },
      },
    },
  ];
  // DOM 编辑工具组（强操作：增删改页面元素/样式）。独立于基础工具集管理，
  // 默认开启，可在设置中关闭；关闭后模型看不到 defs 自然无法调用（TOOL_IMPL 保留但无暴露）
  const DOM_EDIT_DEFS = [
    {
      type: "function",
      function: {
        name: "add_element",
        description:
          "在页面中插入 HTML 元素。anchor 为快照编号（如 3）或 CSS 选择器（如 #main）；position 指定相对锚点的位置（before=锚点前 / after=锚点后 / append=锚点内末尾 / prepend=锚点内开头），缺省 anchor 时插入到 body 末尾。插入内容自动消毒（剥离 on* 事件属性、script/iframe 等危险标签、危险链接）。属改动页面强操作：调用前先向用户说明将插入的内容，用户确认后以 confirmed:true 调用。",
        parameters: {
          type: "object",
          properties: {
            html: { type: "string", description: "要插入的 HTML" },
            position: { type: "string", enum: ["before", "after", "append", "prepend"], description: "相对锚点的位置，缺省 append" },
            anchor: { type: "string", description: "锚点：快照编号或 CSS 选择器，缺省 body" },
            confirmed: { type: "boolean", description: "用户确认为 true" },
          },
          required: ["html", "confirmed"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "remove_element",
        description: "按快照编号移除页面元素（刷新页面即可恢复，但不影响已提交/已保存的数据）。属改动页面强操作：先向用户说明将移除的元素，用户确认后以 confirmed:true 调用。",
        parameters: {
          type: "object",
          properties: {
            idx: { type: "integer", description: "快照中的元素编号" },
            confirmed: { type: "boolean", description: "用户确认为 true" },
          },
          required: ["idx", "confirmed"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "set_style",
        description: "修改快照中指定编号元素的样式（内联 style）。prop 支持 background-color 与 backgroundColor 两种写法，也可用 CSS 变量（--xxx）。属改动页面强操作：先向用户说明修改内容，用户确认后以 confirmed:true 调用。",
        parameters: {
          type: "object",
          properties: {
            idx: { type: "integer", description: "快照中的元素编号" },
            prop: { type: "string", description: "CSS 属性名，如 background-color" },
            value: { type: "string", description: "属性值" },
            confirmed: { type: "boolean", description: "用户确认为 true" },
          },
          required: ["idx", "prop", "value", "confirmed"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "inject_css",
        description: "向页面注入全局样式（重复调用覆盖更新，仅保留一个样式标签）。属改动页面强操作：先向用户说明样式内容，用户确认后以 confirmed:true 调用。",
        parameters: {
          type: "object",
          properties: {
            css: { type: "string", description: "CSS 规则文本" },
            confirmed: { type: "boolean", description: "用户确认为 true" },
          },
          required: ["css", "confirmed"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "create_ui",
        description:
          "创建带事件和动作的 UI 组件（结构化构建，零 JS 注入）。spec 为 JSON 对象描述整棵 UI 树：tag（白名单：div/span/button/input/textarea/select/option/label/a/img/p/ul/li/h1-h6 等）、id/class/text/value/placeholder/checked/href/src/style/attrs/on/children。on 为事件（click/change/input/mouseenter/mouseleave/focus/blur 等）→ 动作对象。动作白名单：navigate{url} 跳转、open_url{url} 新标签页打开、scroll_to{selector} 滚动、set_text{selector,value} 写入输入框、notify{message} 提示、copy{text} 复制、ask_agent{question} 触发主 Agent 提问、run_tool{name,args} 调用任意已注册工具（含 skill）。动作参数支持 {\"ref\":\"#元素id\"} 运行时读取同 UI 树内元素的值（表单场景）。anchor 为快照编号或 CSS 选择器（缺省 body 末尾），position 支持 before/after/append/prepend。属改动页面强操作：调用前先向用户说明将创建的 UI 与动作，用户确认后以 confirmed:true 调用——确认即授权全部动作，之后点击直接执行不再逐次确认。刷新页面后 UI 消失。",
        parameters: {
          type: "object",
          properties: {
            spec: { type: "object", description: "UI 树 JSON：{tag, id?, class?, text?, value?, style?, attrs?, on?, children?}" },
            anchor: { type: "string", description: "锚点：快照编号或 CSS 选择器，缺省 body" },
            position: { type: "string", enum: ["before", "after", "append", "prepend"], description: "相对锚点的位置，缺省 append" },
            confirmed: { type: "boolean", description: "用户确认为 true" },
          },
          required: ["spec", "confirmed"],
        },
      },
    },
  ];
  // take_screenshot：页面视觉截图（只读，无需确认）。双层传递：大图当轮内联 + 缩略图持久化进对话（多轮可见）；
  // 配置了 visionModel 时改由视觉模型解读成文本（主模型无视觉场景）
  const TAKE_SCREENSHOT_DEF = {
    type: "function",
    function: {
      name: "take_screenshot",
      description:
        "截取当前页面视觉（DOM 渲染为图片），用于看清布局、遮挡、样式、图表、渲染结果等文本快照看不出的信息。area: viewport(默认，当前视口) / fullpage(整页，大页面会慢或超安全上限) / element(按快照编号截取指定元素)。若已配置视觉模型，图片由其解读为文本返回；否则大图当轮内联给模型、缩略图存入对话历史。question 可写明关注点（如「顶部弹窗的内容与按钮」「布局是否错乱」），配置了视觉模型时解读更精准。属只读操作，无需确认。",
      parameters: {
        type: "object",
        properties: {
          area: { type: "string", enum: ["viewport", "fullpage", "element"], description: "截图区域，缺省 viewport" },
          idx: { type: "integer", description: "area=element 时必填：快照中的元素编号" },
          maxWidth: { type: "integer", description: "大图最大宽度（px），缺省 1280" },
          question: { type: "string", description: "想从截图中了解什么（可选，作为视觉模型解读的重点）" },
        },
        required: [],
      },
    },
  };
  // run_js 工具定义（默认不启用，设置开关打开后才加入）
  const RUN_JS_DEF = {
    type: "function",
    function: {
      name: "run_js",
      description:
        "在当前页面执行任意 JavaScript（强工具）。代码运行在 Tampermonkey 隔离环境：window 看不到页面 JS 全局（如 window.app），需访问页面真实全局时用 __pageWindow（等同 unsafeWindow，如 __pageWindow.app.__vue_app__）；document 为共享 DOM；跨域请求用 gmFetch。返回结果会被 JSON 序列化。仅用于结构化工具无法完成的操作。",
      parameters: {
        type: "object",
        properties: { code: { type: "string", description: "要执行的 JS 代码" } },
        required: ["code"],
      },
    },
  };

  // ---------- D2.5. 网络/DOM 观察（记录页面请求与 DOM 变化，供 Agent 推断功能与底层 API） ----------
  // 请求记录：注入页面 world（MAIN）的 fetch/XHR/WebSocket/EventSource hook，把请求/响应摘要经 postMessage 回传隔离 world。
  // 注：仅记录 hook 注入后发生的请求；LLM 自身请求（隔离 world 的 fetch）与 GM_xmlhttpRequest 不记录；
  // 记录请求头（含鉴权信息，用途是复刻请求；用户事先知情，network_log 的 mask=true 可打码），请求体/响应体截断；
  // 响应体 content-length > 5MB 时只记 note 不读取，防大下载把全量字节复制进内存。
  // DOM 变化：MutationObserver 节流记录节点增删/文本变化（排除自身 UI）。
  // 存储：LRU，上限 1000 条 / 估算 ~4000KB 字符，超限删最旧。
  const MAX_NET_LOG = 1000;
  const MAX_NET_CHARS = 4000_000;
  let netLog = [];
  function netLogEst(e) {
    let n = (e.url ? e.url.length : 0) + (e.body ? e.body.length : 0) + (e.summary ? e.summary.length : 0);
    if (e.selector) n += e.selector.length;
    if (e.text) n += e.text.length;
    if (e.headers) {
      try {
        n += JSON.stringify(e.headers).length;
      } catch (err) {}
    }
    return n;
  }
  function netLogPush(entry) {
    netLog.push({ ts: Date.now(), ...entry });
    let chars = 0;
    for (const e of netLog) chars += netLogEst(e);
    while (netLog.length > MAX_NET_LOG || (chars > MAX_NET_CHARS && netLog.length > 20)) {
      chars -= netLogEst(netLog.shift());
    }
  }
  // 网络请求 hook（document-start 注入，不依赖 DOM）：unsafeWindow 包装原生 fetch/XHR + 接收回传。
  // - script 标签内联注入会被页面 CSP（script-src 禁 'unsafe-inline'）静默拦截（appendChild 不抛错、
  //   无日志），导致 fetch/xhr hook 完全不生效（window.fetch 仍原生、无 __waNetHooked 标记）——
  //   这正是此前「只有 click/DOM 记录、抓不到网络请求」的根因；改用 unsafeWindow 直接包装绕开 CSP；
  // - document-start 注入先于页面 JS 运行：能拦截解析期间的早期请求，且页面 JS 运行前已包装 fetch/XHR，
  //   框架缓存进闭包的引用（axios 等）也经过 hook（document-end 注入时这些引用已缓存，hook 失效）；
  // - 包装函数运行在隔离 world，内部 window.postMessage 从沙箱 window 发出，来源校验按 origin 放行。
  // 幂等：__waNetHooked 守卫（bootChat 也会再调一次兜底，非 document-start 注入场景同样生效）
  function installNetHook() {
    // message 监听与 wrapping 各自独立幂等：
    // - wrapping 用 W.__waNetHooked 守卫，且置位于「包装全部成功之后」——中途抛错不会留下半装态守卫，
    //   后续调用可重试补齐未完成的部分（A2）；
    // - listener 用 window.__waNetListener 只注册一次：无论 wrapping 是否成功/脚本是否重跑，监听必然存在且不重复
    if (!window.__waNetListener) {
      window.__waNetListener = true;
      window.addEventListener("message", (e) => {
        if (!e.data || !e.data.__waNet) return;
        // 来源校验：hook 在隔离 world 的 window.postMessage 回传，e.source 可能是沙箱 window 或页面 window，
        // 不用 source 恒等判定（跨 world 恒等性不稳）；按同源接收（同源 iframe 也是本站代码），
        // 跨域 iframe / 其他源伪造的 {__waNet} 被 origin 校验拦截（否则伪造请求记录会进 agent 上下文）
        if (e.origin !== location.origin) return;
        const d = e.data;
        if (d.type === "dom") {
          netLogPush(d);
        } else {
          const t = d.type === "xhr" ? "xhr" : d.type === "ws" ? "ws" : d.type === "sse" ? "sse" : "fetch";
          netLogPush({ type: t, method: d.method, url: d.url, status: d.status, ct: d.ct, headers: d.headers, body: d.body, note: d.note, direction: d.direction, phase: d.phase });
        }
      });
    }
    try {
      const W = (typeof unsafeWindow !== "undefined" && unsafeWindow) ? unsafeWindow : window;
      if (W.__waNetHooked) return; // 已注入（脚本重载/多实例）
      const post = (m) => window.postMessage({ __waNet: 1, ...m }, "*");
      const cut = (s, n) => {
        try {
          if (s == null) return ""; // undefined/空 → ""（否则 GET 无 body 会记成字符串 "undefined"）
          s = String(s);
          return s.length > n ? s.slice(0, n) + "…" : s;
        } catch (e) {
          return "";
        }
      };
      const hds = (h) => {
        try {
          if (!h) return null;
          // Headers 实例是页面全局，隔离 world 的 `instanceof Headers` 判不中 → 用 forEach 鸭子类型优先
          if (typeof h.forEach === "function") {
            const o = {};
            h.forEach((v, k) => {
              o[k] = v;
            });
            return o;
          }
          if (Array.isArray(h)) {
            const o = {};
            for (const p of h) o[p[0]] = String(p[1]);
            return o;
          }
          if (typeof h === "object") {
            const o = {};
            for (const k of Object.keys(h)) o[k] = String(h[k]);
            return o;
          }
        } catch (e) {}
        return null;
      };
      // apiLike：记录 http(s)/ws(s) 请求（WS hook 的 url 为 ws://，也须通过）。绝对 URL 快速路径；
      // 相对路径（/x → location.href 解析）也记录——否则页面最常见的相对路径请求（早期资源/同源 API）被漏记
      const apiLike = (u) => {
        const s = String(u || "");
        if (/^https?:/i.test(s) || /^wss?:/i.test(s)) return true;
        try {
          const p = new URL(s, location.href).protocol;
          return p === "http:" || p === "https:" || p === "ws:" || p === "wss:";
        } catch (e) {
          return false;
        }
      };
      // 大响应不全量缓冲：content-length 声明 > NET_RES_CAP 时只记截断 note，不 clone+读取
      // （否则 200MB 下载会被复制两份全量进内存）。无 content-length 的流式大响应仍走 clone 读取（截断 2000 字符）。
      const NET_RES_CAP = 5 * 1024 * 1024;
      const of = W.fetch;
      if (of) {
        W.fetch = async function (...a) {
          const url = typeof a[0] === "string" ? a[0] : a[0] && a[0].url;
          const method = ((a[1] && a[1].method) || "GET").toUpperCase();
          if (apiLike(url)) post({ type: "fetch", phase: "req", url, method, headers: hds(a[1] && a[1].headers), body: cut(a[1] && a[1].body, 300), ts: Date.now() });
          // 注：of 失败直接 reject 透传给调用方（async 天然），不再 catch 里重调原始 fetch——
          // 否则每次网络失败都会把请求打到服务器两次（A1）
          const res = await of.apply(this, a);
          if (apiLike(url)) {
            let ct = "";
            try {
              ct = res.headers && res.headers.get ? res.headers.get("content-type") || "" : "";
            } catch (e) {}
            if (!/event-stream|text\/event-stream/i.test(ct)) {
              try {
                let len = -1;
                try {
                  len = parseInt(res.headers.get("content-length") || "-1", 10);
                } catch (e) {}
                if (len > NET_RES_CAP) {
                  post({ type: "fetch", phase: "res", url, method, status: res.status, ct: ct.slice(0, 40), body: "", note: `响应体 ≥ ${(len / 1048576).toFixed(1)}MB，未记录`, ts: Date.now() });
                } else {
                  const body = await res.clone().text();
                  post({ type: "fetch", phase: "res", url, method, status: res.status, ct: ct.slice(0, 40), body: cut(body, 2000), ts: Date.now() });
                }
              } catch (e) {}
            }
          }
          return res;
        };
      }
      const p = W.XMLHttpRequest && W.XMLHttpRequest.prototype;
      if (p) {
        const oOpen = p.open;
        const oSend = p.send;
        const oSetH = p.setRequestHeader;
        p.open = function (m, u) {
          this.__waUrl = u;
          this.__waMethod = m;
          return oOpen.apply(this, arguments);
        };
        p.setRequestHeader = function (k, v) {
          (this.__waHeaders = this.__waHeaders || {})[String(k)] = String(v);
          return oSetH.apply(this, arguments);
        };
        p.send = function (body) {
          const xhr = this;
          const url = xhr.__waUrl;
          const method = (xhr.__waMethod || "GET").toUpperCase();
          if (apiLike(url)) post({ type: "xhr", phase: "req", url, method, headers: xhr.__waHeaders || null, body: cut(body, 300), ts: Date.now() });
          const done = () => {
            // 触发后自移除：同一 XHR 对象复用 open→send 时旧闭包不残留，避免陈旧/重复 res 记录（C2）
            xhr.removeEventListener("load", done);
            xhr.removeEventListener("error", done);
            xhr.removeEventListener("abort", done);
            if (!apiLike(url)) return;
            let ct = "";
            try {
              ct = xhr.getResponseHeader("content-type") || "";
            } catch (e) {}
            let bodyText = "";
            if (!/event-stream|text\/event-stream/i.test(ct)) {
              try {
                bodyText = xhr.responseText || "";
              } catch (e) {}
            }
            post({ type: "xhr", phase: "res", url, method, status: xhr.status, ct: ct.slice(0, 40), body: cut(bodyText, 2000), ts: Date.now() });
          };
          if (xhr.addEventListener) {
            xhr.addEventListener("load", done);
            xhr.addEventListener("error", done);
            xhr.addEventListener("abort", done);
          }
          return oSend.apply(this, arguments);
        };
      }
      // WebSocket：子类包装（class extends 原构造，instanceof/原型链不变），记录 open / 收消息(in) / 发消息(out) / close / error
      if (typeof W.WebSocket === "function") {
        const OrigWS = W.WebSocket;
        const oWsSend = OrigWS.prototype.send;
        const WsProxy = class extends OrigWS {
          constructor(...a) {
            const u = typeof a[0] === "string" ? a[0] : "";
            super(...a);
            this.__waUrl = u;
            if (apiLike(u)) post({ type: "ws", phase: "open", url: u, ts: Date.now() });
            this.addEventListener("message", (ev) => {
              if (!apiLike(u)) return;
              let data = "";
              try {
                const raw = ev.data;
                data = typeof raw === "string" ? raw : raw && raw.toString ? raw.toString() : String(raw);
              } catch (e) {}
              post({ type: "ws", phase: "msg", url: u, direction: "in", body: cut(data, 2000), ts: Date.now() });
            });
            this.addEventListener("close", () => {
              if (apiLike(u)) post({ type: "ws", phase: "close", url: u, ts: Date.now() });
            });
            this.addEventListener("error", () => {
              if (apiLike(u)) post({ type: "ws", phase: "error", url: u, ts: Date.now() });
            });
          }
        };
        WsProxy.prototype.send = function (data) {
          try {
            if (apiLike(this.__waUrl)) {
              let s = "";
              try {
                s = typeof data === "string" ? data : data && data.toString ? data.toString() : String(data);
              } catch (e) {}
              post({ type: "ws", phase: "msg", url: this.__waUrl, direction: "out", body: cut(s, 300), ts: Date.now() });
            }
          } catch (e) {}
          return oWsSend.apply(this, arguments);
        };
        W.WebSocket = WsProxy;
      }
      // EventSource：子类包装，记录 open / 消息 / error
      if (typeof W.EventSource === "function") {
        const OrigES = W.EventSource;
        const EsProxy = class extends OrigES {
          constructor(...a) {
            const u = typeof a[0] === "string" ? a[0] : "";
            super(...a);
            this.__waUrl = u;
            if (apiLike(u)) post({ type: "sse", phase: "open", url: u, ts: Date.now() });
            this.addEventListener("message", (ev) => {
              if (!apiLike(u)) return;
              let data = "";
              try {
                data = typeof ev.data === "string" ? ev.data : String(ev.data == null ? "" : ev.data);
              } catch (e) {}
              post({ type: "sse", phase: "msg", url: u, body: cut(data, 2000), ts: Date.now() });
            });
            this.addEventListener("error", () => {
              if (apiLike(u)) post({ type: "sse", phase: "error", url: u, ts: Date.now() });
            });
          }
        };
        W.EventSource = EsProxy;
      }
      W.__waNetHooked = true; // 包装全部成功后才置位（中途抛错不留下半装态守卫，后续调用可重试）
    } catch (e) {
      console.log("[web-assist] 网络 hook 注入失败:", e.message);
    }
  }
  // DOM/点击观察（DOMContentLoaded 后由 bootChat 调用，需 document.body 就绪）：
  // MutationObserver 节流记录 DOM 变化 + 用户真实点击（isTrusted），配合请求日志重建「操作→API→DOM 更新」链路
  function installNetObserver() {
    // DOM 变化：300ms 节流聚合（每批最多 5 条），排除自身 UI
    let domBatch = [];
    const flushDom = () => {
      if (!domBatch.length) return;
      netLogPush({ type: "dom", summary: domBatch.slice(0, 5).join("; "), ts: Date.now() });
      domBatch = [];
    };
    const domTimer = debounce(flushDom, 300);
    try {
      const obs = new MutationObserver((muts) => {
        for (const mu of muts) {
          if (domBatch.length >= 5) break;
          // 文本节点无 closest：先取父元素再判（否则自身 UI 内 characterData 变化混入 DOM 日志，A3）
          const muHost = mu.target && mu.target.nodeType === 3 ? mu.target.parentElement : mu.target;
          if (muHost && muHost.closest && muHost.closest("#webassist-root")) continue;
          if (mu.type === "characterData") {
            const t = String(mu.target.nodeValue || "").trim();
            if (t) { domBatch.push("文本:" + t.slice(0, 60)); domTimer(); }
          } else if (mu.type === "childList") {
            for (const n of mu.addedNodes) {
              if (domBatch.length >= 5) break;
              if (n.nodeType === 1) {
                const text = (n.innerText || "").replace(/\s+/g, " ").trim().slice(0, 50);
                domBatch.push("增<" + n.tagName.toLowerCase() + ">" + (text ? " " + text : ""));
                domTimer();
              }
            }
            for (const n of mu.removedNodes) {
              if (domBatch.length >= 5) break;
              if (n.nodeType === 1) { domBatch.push("删<" + n.tagName.toLowerCase() + ">"); domTimer(); }
            }
          }
        }
      });
      if (document.body) obs.observe(document.body, { childList: true, subtree: true, characterData: true });
    } catch (e) {}
    // 点击事件（用户真实点击，isTrusted=true 才记录；排除本脚本合成点击与自身 UI）：
    // 记录目标元素信息，配合请求/DOM 变化让 Agent 重建「用户操作(点击)→API→DOM 更新」链路
    let lastClickSig = "";
    let lastClickTs = 0;
    document.addEventListener(
      "click",
      (e) => {
        if (!e.isTrusted || !e.target || !e.target.closest) return;
        if (e.target.closest("#webassist-root")) return;
        const el = e.target.closest("a,button,input,textarea,select,summary,label,[role],[onclick],[contenteditable]") || e.target;
        const text = (el.innerText || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 50);
        const sig = el.id + "|" + el.tagName + "|" + text + "|" + (typeof el.className === "string" ? el.className : "");
        if (sig === lastClickSig && Date.now() - lastClickTs < 500) return; // 同元素 500ms 内去重（双击/连点合并）
        lastClickSig = sig;
        lastClickTs = Date.now();
        netLogPush({
          type: "click",
          tag: el.tagName.toLowerCase(),
          text,
          id: el.id || "",
          cls: typeof el.className === "string" ? el.className.slice(0, 60) : "",
          selector: uniqueSelector(el),
        });
      },
      true
    );
  }

  // ---------- D2. DOM 编辑工具辅助（确认 / 消毒 / 属性归一） ----------
  // 写操作统一走 needConfirmation：先向用户说明，confirmed:true 后才真正执行（与 save_skill 同模式）
  function needConfirm(message) {
    return { ok: false, need_confirmation: true, message };
  }
  // 追加记忆：行级去重（完全相同行不重复追加），超 MEMORY_MAX 时旧记忆用 LLM 总结（LLM 不可用降级首句缩略），不整条丢弃
  // 旧记忆启发式缩略（appendMemory 降级 + buildMemoryBlock 注入兜底共用）：逐行首句缩略，超上限再截
  function slimMemoryText(oldPart) {
    const summarized = String(oldPart || "")
      .split("\n")
      .map((l) => firstSentence(l.trim(), 80))
      .filter(Boolean)
      .join(" · ");
    const capped = summarized.length > MEMORY_MAX / 2 ? summarized.slice(0, MEMORY_MAX / 2) + "…" : summarized;
    return capped ? `[旧记忆缩略] ${capped}` : "";
  }
  // LLM 总结旧记忆为紧凑摘要（LLM 未配置/失败返回 null，调用方降级为启发式缩略）
  async function summarizeMemoryText(text) {
    if (!chatSettings.apiBase || !chatSettings.apiKey || !chatSettings.model) return null;
    const deltas = { content: "" };
    await streamCompletion(
      [
        {
          role: "system",
          content:
            "你是记忆压缩助手。把以下长期记忆压缩成结构化中文摘要，保留关键经验、结论与可复用的操作要点，用简洁条目呈现；不要编造原文没有的内容。",
        },
        { role: "user", content: String(text).slice(-10000) },
      ],
      (delta) => {
        if (delta.content) deltas.content += delta.content;
      },
      undefined,
      { tools: null, maxRetries: 1 }
    );
    const s = deltas.content.trim();
    return s || null;
  }
  async function appendMemory(cur, add) {
    const lines = [];
    const seen = new Set();
    for (const l of String(cur || "").split("\n")) {
      const t = l.trim();
      if (t && !seen.has(t)) {
        seen.add(t);
        lines.push(l);
      }
    }
    for (const l of String(add || "").split("\n")) {
      const t = l.trim();
      if (t && !seen.has(t)) {
        seen.add(t);
        lines.push(l);
      }
    }
    let out = lines.join("\n");
    if (out.length > MEMORY_MAX) {
      // 旧记忆不整条丢弃：优先用 LLM 总结为紧凑摘要（保留语义），LLM 不可用/失败降级为逐行首句缩略
      const keep = out.slice(-MEMORY_MAX);
      const oldPart = out.slice(0, -MEMORY_MAX);
      let summary = null;
      try {
        summary = await summarizeMemoryText(oldPart);
      } catch (e) {
        console.warn(`[web-assist] 记忆总结失败，降级为缩略: ${e.message}`);
      }
      if (summary) {
        out = `[旧记忆总结] ${summary}\n${keep}`;
      } else {
        const slim = slimMemoryText(oldPart);
        out = (slim ? slim + "\n" : "") + keep;
      }
    }
    return out;
  }
  function isSafeHref(h) {
    return !/^\s*(javascript|vbscript|data):/i.test(String(h || "").trim());
  }
  // 减害消毒（非白名单净化，不承诺绝对安全）：剥 on* 事件属性、危险标签、危险链接、style 内危险表达式
  function sanitizeHtmlForInsert(html) {
    const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
    const DANGEROUS = new Set(["script", "iframe", "object", "embed", "meta", "link", "base", "form", "input", "button", "textarea", "select"]);
    const walk = (el) => {
      for (const child of Array.from(el.children)) {
        if (DANGEROUS.has(child.tagName.toLowerCase())) {
          child.remove();
          continue;
        }
        for (const attr of Array.from(child.attributes)) {
          const name = attr.name.toLowerCase();
          if (name.startsWith("on")) {
            child.removeAttribute(attr.name);
          } else if (/^(href|src|action|formaction|background|xlink:href)$/.test(name) && !isSafeHref(attr.value)) {
            child.removeAttribute(attr.name);
          }
        }
        const st = child.getAttribute("style");
        if (st && /expression\s*\(|url\s*\(\s*['"]?\s*javascript:/i.test(st)) child.removeAttribute("style");
        walk(child);
      }
    };
    walk(doc.body || doc.documentElement);
    return (doc.body || doc.documentElement).innerHTML;
  }
  // CSS 属性名归一：background-color → backgroundColor（普通属性 camelCase 赋值，CSS 变量走 setProperty）。
  // 只允许字母数字连字符，防止非法属性名写入 style 对象
  function normalizeCssProp(prop) {
    const s = String(prop || "").trim();
    if (!s) return "";
    if (s.startsWith("--")) return s;
    if (!/^[a-zA-Z][a-zA-Z0-9-]*$/.test(s)) return "";
    return s.includes("-") ? s.replace(/-([a-z])/g, (m, c) => c.toUpperCase()) : s;
  }

  // ---------- D3. create_ui：结构化 UI 构建（白名单元素/事件/动作，零 JS 注入） ----------
  // 事件用 addEventListener 闭包绑定动作对象（不是 HTML on* 属性，消毒不会剥除）；
  // 动作是白名单 JSON 对象，参数支持 {"ref":"#id"} 运行时读取同 UI 树内元素的值。
  // 创建时 confirmed:true 确认 spec 即授权全部动作，点击时直接执行（不逐次确认）。
  const UI_TAG_WHITELIST = new Set([
    "div", "span", "button", "input", "textarea", "select", "option", "label", "a", "img", "p", "ul", "ol", "li",
    "h1", "h2", "h3", "h4", "h5", "h6", "br", "hr", "section", "header", "footer", "main", "aside", "nav",
    "table", "thead", "tbody", "tr", "td", "th", "strong", "em", "code", "pre", "small",
  ]);
  const UI_INPUT_TYPES = new Set(["text", "search", "password", "number", "checkbox", "radio", "button", "range", "email", "url", "date", "time"]);
  const UI_ATTR_WHITELIST = new Set([
    "id", "class", "title", "placeholder", "value", "checked", "href", "src", "name", "type", "rows", "cols",
    "min", "max", "step", "alt", "target", "rel", "autocomplete", "spellcheck", "disabled", "readonly",
  ]);
  const UI_EVENT_NAMES = new Set(["click", "change", "input", "mouseenter", "mouseleave", "mousedown", "mouseup", "keydown", "keyup", "focus", "blur"]);
  const UI_ACTION_TYPES = new Set(["navigate", "open_url", "scroll_to", "set_text", "notify", "copy", "ask_agent", "run_tool"]);
  // 动作执行器：白名单类型 + 参数校验；ref 运行时从 idMap 读值；run_tool/copy 为异步路径
  // ---- D3.1 create_ui：结构化 UI 构建与动作执行 ----
  async function runUiAction(action, idMap) {
    if (!action || typeof action !== "object" || !UI_ACTION_TYPES.has(action.type)) {
      return { ok: false, error: `未知动作类型: ${action && action.type}` };
    }
    const resolve = (v) => {
      if (v && typeof v === "object" && v.ref) {
        const el = idMap.get(String(v.ref).replace(/^#/, ""));
        if (!el) return "";
        return el.value != null ? String(el.value) : String(el.textContent || "");
      }
      return v;
    };
    const a = action;
    if (a.type === "navigate") {
      const url = resolve(a.url);
      if (!url) return { ok: false, error: "navigate 缺少 url" };
      if (!isSafeHref(url)) return { ok: false, error: "navigate 仅支持 http/https/相对路径链接" };
      location.href = url;
      return { ok: true, message: `正在跳转: ${url}` };
    }
    if (a.type === "open_url") {
      const url = String(resolve(a.url) || "");
      if (!/^https?:\/\//i.test(url)) return { ok: false, error: "open_url 仅支持 http/https 链接" };
      window.open(url, "_blank", "noopener");
      return { ok: true, message: `已在新标签页打开: ${url}` };
    }
    if (a.type === "scroll_to") {
      const sel = String(resolve(a.selector) || "");
      const el = document.querySelector(sel);
      if (!el) return { ok: false, error: `scroll_to 找不到元素: ${sel}` };
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      return { ok: true };
    }
    if (a.type === "set_text") {
      const sel = String(resolve(a.selector) || "");
      const raw = resolve(a.value);
      const value = String(raw == null ? "" : raw);
      const el = document.querySelector(sel);
      if (!el) return { ok: false, error: `set_text 找不到元素: ${sel}` };
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
      } else if (el.isContentEditable) {
        el.textContent = value;
      } else {
        el.setAttribute("value", value);
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true };
    }
    if (a.type === "notify") {
      notify(String(resolve(a.message) || ""));
      return { ok: true };
    }
    if (a.type === "copy") {
      const text = String(resolve(a.text) || "");
      try {
        await navigator.clipboard.writeText(text);
      } catch (e) {
        // 降级：隐藏 textarea + execCommand（同 copyText 的兼容路径）
        try {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
        } catch (e2) {
          return { ok: false, error: "复制失败（剪贴板不可用）" };
        }
      }
      return { ok: true, message: "已复制" };
    }
    if (a.type === "ask_agent") {
      askAgentFromUi(String(resolve(a.question) || ""));
      return { ok: true };
    }
    if (a.type === "run_tool") {
      const name = String(a.name || "");
      const impl = findToolImpl(name);
      if (!impl) return { ok: false, error: `run_tool 未知工具: ${name}` };
      const args = a.args && typeof a.args === "object" ? a.args : {};
      const resolved = {};
      for (const [k, v] of Object.entries(args)) {
        resolved[k] = v && typeof v === "object" && v.ref ? resolve(v) : v;
      }
      return Promise.resolve(impl(resolved))
        .then((r) => {
          if (r && r.need_confirmation) {
            return { ok: false, error: `工具 ${name} 需要确认，无法从 UI 直接执行` };
          }
          return { ok: true, message: `工具 ${name} 已执行${r && r.message ? "：" + r.message : ""}` };
        })
        .catch((e) => ({ ok: false, error: `工具 ${name} 执行异常: ${e.message}` }));
    }
    return { ok: false, error: "未实现的动作" };
  }
  // 递归构建 UI 节点：白名单逐项校验，违规记入 errors（任一违规即拒绝整棵树，安全边界不静默放宽）
  function buildUiNode(spec, idMap, errors) {
    if (!spec || typeof spec !== "object") {
      errors.push("UI 节点需为对象");
      return null;
    }
    const tag = String(spec.tag || "div").toLowerCase();
    if (!UI_TAG_WHITELIST.has(tag)) {
      errors.push(`tag 不在白名单: ${tag}`);
      return null;
    }
    const node = document.createElement(tag);
    if (spec.id) node.id = String(spec.id);
    if (spec.class) node.className = String(spec.class);
    if (spec.text != null) node.textContent = String(spec.text);
    if (spec.value != null && (tag === "input" || tag === "textarea")) node.value = String(spec.value);
    if (spec.style && typeof spec.style === "object") {
      for (const [k, v] of Object.entries(spec.style)) {
        const prop = normalizeCssProp(k);
        if (!prop) continue;
        try {
          if (prop.startsWith("--")) node.style.setProperty(prop, String(v));
          else node.style[prop] = String(v);
        } catch (e) {}
      }
    }
    if (spec.attrs && typeof spec.attrs === "object") {
      for (const [k, v] of Object.entries(spec.attrs)) {
        const name = String(k).toLowerCase();
        if (!UI_ATTR_WHITELIST.has(name)) {
          errors.push(`属性不在白名单: ${name}`);
          continue;
        }
        if ((name === "href" || name === "src") && !isSafeHref(v)) {
          errors.push(`危险链接被忽略: ${name}`);
          continue;
        }
        if (tag === "input" && name === "type" && !UI_INPUT_TYPES.has(String(v))) {
          errors.push(`input type 不在白名单: ${v}`);
          continue;
        }
        if (name === "value") {
          if (tag === "input" || tag === "textarea") node.value = String(v);
          else node.setAttribute(name, String(v));
        } else if (name === "checked") {
          node.checked = !!v;
        } else {
          node.setAttribute(name, String(v));
        }
      }
    }
    // 事件 → 动作：闭包绑定动作对象；阻止默认行为（如 a 标签点击不跳转而执行动作）
    if (spec.on && typeof spec.on === "object") {
      for (const [evtName, action] of Object.entries(spec.on)) {
        if (!UI_EVENT_NAMES.has(evtName)) {
          errors.push(`事件不在白名单: ${evtName}`);
          continue;
        }
        if (!action || typeof action !== "object" || !UI_ACTION_TYPES.has(action.type)) {
          errors.push(`事件 ${evtName} 的动作不合法`);
          continue;
        }
        node.addEventListener(evtName, (ev) => {
          ev.preventDefault();
          const r = runUiAction(action, idMap);
          if (r && typeof r.then === "function") {
            // run_tool 为异步：完成后回显错误
            r.then((res) => {
              if (res && !res.ok) notify(res.error, "error");
            });
          } else if (r && !r.ok) {
            notify(r.error, "error");
          }
        });
      }
    }
    if (spec.children && Array.isArray(spec.children)) {
      for (const child of spec.children) {
        const cn = buildUiNode(child, idMap, errors);
        if (cn) node.appendChild(cn);
      }
    }
    if (spec.id) idMap.set(String(spec.id), node); // 供 ref 运行时取值的元素映射
    return node;
  }
  // 树概要描述（确认弹窗展示实际将创建的内容）
  function describeUiTree(spec, depth = 0) {
    const tag = String(spec.tag || "div");
    let line = "  ".repeat(depth) + `<${tag}>`;
    if (spec.text != null) line += ` "${truncateText(spec.text, 20)}"`;
    if (spec.id) line += ` #${spec.id}`;
    if (spec.on) {
      const evts = Object.entries(spec.on).map(([e, a]) => `${e}→${a.type}`).join(",");
      if (evts) line += ` [${evts}]`;
    }
    const parts = [line];
    for (const c of spec.children || []) parts.push(...describeUiTree(c, depth + 1));
    return parts;
  }
  function countUiNodes(spec) {
    let n = 1;
    for (const c of spec.children || []) n += countUiNodes(c);
    return n;
  }
  // ask_agent 动作：打开主面板并发送问题（未配置 LLM 时 runAgent 自动引导设置）
  function askAgentFromUi(question) {
    const text = String(question || "").trim();
    if (!text) return;
    const panel = document.getElementById("webassist-panel");
    if (panel && !panel.classList.contains("pc-open")) togglePanel();
    const input = document.getElementById("pc-input");
    if (input) {
      input.value = text;
      autoResize(input);
      updateSendBtn();
      sendMessage();
    }
  }
  // save_skill：将流程固化为可复用自定义工具（写操作，需用户确认）
  const SAVE_SKILL_DEF = {
    type: "function",
    function: {
      name: "save_skill",
      description:
        "将当前完成的操作流程固化为一个可复用的自定义工具（skill），保存后立即生效并持久化，后续对话可直接调用。implementation 为 JS 函数体字符串（async (args) => {...}），在页面上下文执行，可用 document/window/fetch 及 __wa 辅助函数（$/$/sleep/click/text/input/gmFetch）。属于写操作：调用前先向用户说明工具名与功能，用户确认后以 confirmed:true 调用。",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "工具名（字母开头，如 search_result）" },
          description: { type: "string", description: "工具功能说明（LLM 依据它选择调用）" },
          parameters: { type: "object", description: "参数 JSON schema（OpenAI 格式），缺省为无参数" },
          implementation: { type: "string", description: "JS 函数体字符串：async (args) => {...}" },
          scope: { type: "string", enum: ["global", "site"], description: "作用域：global=跨域名全局可用（默认）；site=仅当前域名（工具与特定站点强绑定时使用）" },
          confirmed: { type: "boolean", description: "用户已确认为 true" },
        },
        required: ["name", "description", "implementation"],
      },
    },
  };
  // manage_skills：列出/验证/编辑/删除已固化的自定义工具（skill）
  const MANAGE_SKILLS_DEF = {
    type: "function",
    function: {
      name: "manage_skills",
      description:
        "管理已固化的自定义工具（skill）：list 列出全部工具及功能；verify 校验指定工具的编译与有效性（调用自定义工具报错时，先 verify 定位问题）；update 编辑（提供 newDescription/newParameters/newImplementation 之一即可覆盖，未提供字段保留原值）；delete 删除。update/delete 为写操作，需用户确认后以 confirmed:true 调用。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "verify", "update", "delete"], description: "操作类型" },
          name: { type: "string", description: "目标工具名（verify/update/delete 必填）" },
          scope: { type: "string", enum: ["global", "site"], description: "作用域（verify/update/delete 用，默认 site=当前域名；list 返回全部并标注作用域）" },
          newDescription: { type: "string", description: "update 时的新功能说明（可选）" },
          newParameters: { type: "object", description: "update 时的新参数 schema（可选）" },
          newImplementation: { type: "string", description: "update 时的新 JS 函数体（可选，会先编译校验）" },
          confirmed: { type: "boolean", description: "update/delete 用户确认为 true" },
        },
        required: ["action"],
      },
    },
  };
  // ---- D3.2 内置操作工具（TOOL_IMPL：快照/点击/输入/按键/下拉/滚动/读取/跳转/搜索…） ----
  const TOOL_IMPL = {
    async take_screenshot(args = {}) {
      const area = String(args.area || "viewport").toLowerCase();
      if (!["viewport", "fullpage", "element"].includes(area)) {
        return { ok: false, error: `未知截图区域: ${area}（支持 viewport / fullpage / element）` };
      }
      try {
        const rendered = await renderScreenshot(area, args.idx);
        if (!rendered.ok) return { ok: false, error: rendered.error };
        const canvas = rendered.canvas;
        const big = scaleCanvasDataUrl(canvas, parseInt(args.maxWidth, 10) || 1280, 0.75);
        const thumb = makeThumbDataUrl(canvas);
        const result = {
          ok: true,
          __screenshot: true,
          width: big.width,
          height: big.height,
          area,
          dataUrl: big.dataUrl, // 当轮内联（toolResultForApi），不持久化
          thumbUrl: thumb.dataUrl, // 持久化进对话（多轮可见）
        };
        // 配置了独立视觉模型：主模型无视觉，由视觉模型解读成文本（question 为解读重点），不再内联图片
        if ((chatSettings.visionModel || "").trim()) {
          result.__visionText = await describeScreenshot(big.dataUrl, args.question);
        }
        return result;
      } catch (e) {
        return { ok: false, error: `截图失败: ${e.message}` };
      }
    },
    async memorize(args = {}) {
      const content = String(args.content || "").trim();
      if (!content) return { ok: false, error: "记录内容为空" };
      const scope = args.scope === "site" ? "site" : "global";
      if (args.confirmed !== true) {
        return needConfirm(
          `将把以下内容记入长期记忆（${scope === "site" ? `本站 ${location.hostname}` : "全局"}，跨会话持久化）：\n${truncateText(content, 300)}`
        );
      }
      const key = scope === "site" ? "siteMemoryRaw" : "memoryRaw";
      chatSettings[key] = await appendMemory(chatSettings[key], content);
      saveSettings({ [key]: chatSettings[key] });
      return {
        ok: true,
        message: `已记入${scope === "site" ? "本站" : "全局"}长期记忆（刷新/新会话仍生效）`,
        memory: String(chatSettings[key] || "").slice(-600),
      };
    },
    async manage_memory(args = {}) {
      const scope = args.scope === "site" ? "site" : "global";
      const key = scope === "site" ? "siteMemoryRaw" : "memoryRaw";
      const cur = String(chatSettings[key] || "");
      if (args.action === "list") {
        return { ok: true, scope, memory: cur.slice(-2000) || "（暂无记忆）" };
      }
      if (args.action === "delete") {
        const kw = String(args.contains || "").trim();
        if (!kw) return { ok: false, error: "缺少删除关键字 contains" };
        if (args.confirmed !== true) {
          return needConfirm(`将从${scope === "site" ? "本站" : "全局"}记忆中删除包含「${kw}」的条目`);
        }
        const kept = cur.split("\n").filter((l) => !l.includes(kw)).join("\n");
        chatSettings[key] = kept;
        saveSettings({ [key]: chatSettings[key] });
        return { ok: true, message: "已删除匹配条目", memory: kept.slice(-600) };
      }
      return { ok: false, error: "未知操作（支持 list / delete）" };
    },
    async page_snapshot() {
      return getPageSnapshot();
    },
    async click_element(args = {}) {
      const el = elByIdx(args.idx);
      if (!el || !document.contains(el)) return aliveError();
      try {
        el.scrollIntoView({ block: "center" });
        if (el.tagName === "DETAILS") {
          el.open = !el.open;
          return { ok: true, message: "已切换展开/收起" };
        }
        // 链接的 click 默认动作可能加载新文档；SPA 指纹不能证明框架一定会拦截当前链接。
        // 因此只有可证明不会换页的同页 #锚点免确认，其余 a[href] 在派发事件前一律要求 confirmed:true。
        if (el.tagName === "A" && el.href && args.confirmed !== true) {
          let target = null;
          try {
            target = new URL(el.getAttribute("href") || el.href, location.href);
          } catch (e) {}
          const samePageAnchor = !!(
            target &&
            target.origin === location.origin &&
            target.pathname === location.pathname &&
            target.search === location.search &&
            target.hash
          );
          if (!samePageAnchor) {
            const destination = target && target.origin !== location.origin
              ? `该链接跨源（${target.origin}）`
              : "该链接不是同页锚点";
            return needConfirm(
              `确认点击链接跳转到 ${el.href}？\n⚠️ ${destination}，点击可能整页刷新或离开当前页面，Agent 运行状态将重置（对话记录与页面标注已持久化，刷新后可在新页面继续对话）。`
            );
          }
        }
        // 真实点击序列：focus + pointerdown/mousedown/pointerup/mouseup/click（带元素中心坐标）。
        // 现代框架（React/Vue）控件常监听 pointer/mousedown 序列而非裸 click，el.click() 可能无效。
        // 对齐 page-agent：getBoundingClientRect 实时取中心点后派发完整 W3C 事件序列
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        // 遮挡校验：elementFromPoint 命中最顶层元素，若不在目标内 → 目标被浮层/其他元素覆盖，不盲目点击
        //（对齐 page-agent isTopElement 思路；命中自身或子元素视为可达；命中本脚本 UI 不算页面遮挡）
        const topEl = document.elementFromPoint(cx, cy);
        if (topEl && !(topEl === el || el.contains(topEl)) && !(topEl.closest && topEl.closest("#webassist-root"))) {
          const blockDesc = truncateText(
            String(topEl.innerText || topEl.getAttribute("aria-label") || topEl.tagName || "").replace(/\s+/g, " ").trim(),
            30
          );
          return {
            ok: false,
            error: `元素 ${args.idx} 被「${blockDesc || "未知元素"}」遮挡，无法点击（可能需先关闭浮层/弹窗，可再调用 page_snapshot 查看当前状态）`,
          };
        }
        if (el.isConnected) el.focus();
        dispatchMouseSequence(el, {
          button: args.button === "right" ? 2 : args.button === "middle" ? 1 : 0,
          clickCount: parseInt(args.clickCount, 10) || 1,
          modifiers: keyFlagsFor(args.modifiers),
          cx, cy,
        });
        return { ok: true };
      } catch (e) {
        return { ok: false, error: `点击失败: ${e.message}` };
      }
    },
    async input_text(args = {}) {
      const el = elByIdx(args.idx);
      if (!el || !document.contains(el)) return aliveError();
      const value = String(args.text == null ? "" : args.text);
      try {
        let firedInput = false;
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
          Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
        } else if (el.isContentEditable) {
          // 富文本/contenteditable 输入（对齐 page-agent）：合成 beforeinput 序列（全删+插入）→ innerText 赋值
          // → InputEvent("input")；赋值后校验 innerText 是否生效，未生效（编辑器接管）用 execCommand('insertText') 兜底
          firedInput = true;
          const applyViaCe = () => {
            el.focus();
            const sel = window.getSelection();
            const r = document.createRange();
            r.selectNodeContents(el);
            sel.removeAllRanges();
            sel.addRange(r);
            el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContent", data: null, dataTransfer: null, composed: true }));
            el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: value, dataTransfer: null, composed: true }));
            el.innerText = value;
            sel.removeAllRanges();
            el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: value }));
            return String(el.innerText || "").trim() === value.trim();
          };
          let ok = applyViaCe();
          if (!ok) {
            // 编辑器拦截 innerText 直赋（富文本编辑器接管）：execCommand('insertText') 标准路径
            try {
              el.focus();
              const r2 = document.createRange();
              r2.selectNodeContents(el);
              const sel2 = window.getSelection();
              sel2.removeAllRanges();
              sel2.addRange(r2);
              document.execCommand("selectAll");
              document.execCommand("insertText", false, value);
              ok = String(el.innerText || "").trim() === value.trim();
            } catch (e2) {}
          }
          if (!ok) el.innerText = value; // 最终兜底：直赋（编辑器不拦截时 innerText 可直接生效）
        } else {
          el.setAttribute("value", value);
        }
        if (!firedInput) el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: `输入失败: ${e.message}` };
      }
    },
    async press_key(args = {}) {
      const keyMap = {
        enter: "Enter", escape: "Escape", esc: "Escape", tab: "Tab", backspace: "Backspace",
        delete: "Delete", arrowup: "ArrowUp", arrowdown: "ArrowDown", arrowleft: "ArrowLeft",
        arrowright: "ArrowRight", space: " ", home: "Home", end: "End",
        pageup: "PageUp", pagedown: "PageDown", shift: "Shift", control: "Control",
        ctrl: "Control", alt: "Alt", meta: "Meta", cmd: "Meta",
      };
      const k = keyMap[String(args.key || "").toLowerCase()] || String(args.key || "");
      if (!k) return { ok: false, error: "缺少 key" };
      let target = null;
      if (args.idx != null) {
        target = elByIdx(args.idx);
        if (!target || !document.contains(target)) return aliveError();
      } else {
        target = document.activeElement;
        if (!target) return { ok: false, error: "当前没有聚焦的元素" };
      }
      target.focus();
      const spec = keySpecFor(k);
      const init = {
        key: spec.key, code: spec.code, keyCode: spec.keyCode, which: spec.which,
        location: spec.location, bubbles: true, cancelable: true,
        ...keyFlagsFor(args.modifiers),
      };
      target.dispatchEvent(new KeyboardEvent("keydown", init));
      target.dispatchEvent(new KeyboardEvent("keyup", init));
      return { ok: true };
    },
    async select_option(args = {}) {
      const el = elByIdx(args.idx);
      if (!el || !document.contains(el)) return aliveError();
      if (el.tagName !== "SELECT") return { ok: false, error: "该元素不是下拉框(select)" };
      const idx = Array.from(el.options).findIndex((o) => o.value === args.value || o.text === args.value);
      if (idx === -1) {
        return {
          ok: false,
          error: `选项不存在: ${args.value}（可选: ${Array.from(el.options).map((o) => o.text).join(" / ").slice(0, 200)}）`,
        };
      }
      // React 受控 select：value tracker 感知——原生 setter 设置值后触发 change/input，
      // 直接 el.selectedIndex = idx 会绕过 React tracker 导致 onChange 不触发；Vue v-model 监听 change 亦兼容
      const opt = el.options[idx];
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, opt.value);
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return { ok: true, message: `已选择: ${opt.text}` };
    },
    async hover_element(args = {}) {
      const el = elByIdx(args.idx);
      if (!el || !document.contains(el)) return aliveError();
      // 完整悬停序列（对齐 page-agent hover 阶段）：pointerover→pointerenter→mouseover→mouseenter，带元素中心坐标
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const win = (el && el.ownerDocument && el.ownerDocument.defaultView) || window;
      const base = { bubbles: true, cancelable: true, view: win, clientX: cx, clientY: cy };
      el.dispatchEvent(makeUiEvent(win.PointerEvent || PointerEvent, "pointerover", { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      el.dispatchEvent(makeUiEvent(win.PointerEvent || PointerEvent, "pointerenter", { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      el.dispatchEvent(makeUiEvent(win.MouseEvent || MouseEvent, "mouseover", base));
      el.dispatchEvent(makeUiEvent(win.MouseEvent || MouseEvent, "mouseenter", base));
      return { ok: true };
    },
    async check_element(args = {}) {
      const el = elByIdx(args.idx);
      if (!el || !document.contains(el)) return aliveError();
      const tag = el.tagName;
      const type = (el.getAttribute && el.getAttribute("type") || "").toLowerCase();
      const role = el.getAttribute && el.getAttribute("role") || "";
      const isCheck = (tag === "INPUT" && (type === "checkbox" || type === "radio")) ||
        ["checkbox", "radio", "switch"].includes(role);
      if (!isCheck) return { ok: false, error: "该元素不是复选框/单选钮/开关（input[type=checkbox|radio] 或 role=checkbox/radio/switch）" };
      // 当前状态：原生 input 读 checked；role 元素读 aria-checked
      const cur = tag === "INPUT" ? !!el.checked : String(el.getAttribute("aria-checked") || "false") === "true";
      const want = args.checked == null ? !cur : !!args.checked;
      if (cur === want) return { ok: true, message: `已处于${want ? "勾选" : "未勾选"}状态，无需操作` };
      // 原生 checkbox/radio：el.click() 触发浏览器默认 toggle + React/Vue onChange——合成
      // dispatchEvent(new MouseEvent('click')) 无默认行为（isTrusted=false），不会切换 checked；
      // role 元素（非原生控件）用完整点击序列并手动切 aria-checked
      if (tag === "INPUT") {
        el.click();
      } else {
        const r2 = el.getBoundingClientRect();
        dispatchMouseSequence(el, { button: 0, clickCount: 1, cx: r2.left + r2.width / 2, cy: r2.top + r2.height / 2 });
        if (el.hasAttribute("aria-checked")) {
          el.setAttribute("aria-checked", String(!(String(el.getAttribute("aria-checked")) === "true")));
        }
      }
      // 点击后校验：若状态未变且非 React 受控（无 __reactProps$ 标记），用原生 setter + change 兜底
      const after = tag === "INPUT" ? !!el.checked : String(el.getAttribute("aria-checked") || "false") === "true";
      if (after !== want) {
        const isReact = Object.keys(el).some((k) => k.startsWith("__reactProps$"));
        if (!isReact) {
          if (tag === "INPUT") {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "checked").set.call(el, want);
          } else {
            el.setAttribute("aria-checked", String(want));
          }
          el.dispatchEvent(new Event("change", { bubbles: true }));
          el.dispatchEvent(new Event("input", { bubbles: true }));
          return { ok: true, message: `已${want ? "勾选" : "取消勾选"}（点击未生效，已用属性+change 兜底）` };
        }
        return { ok: false, error: `点击后状态未改变（组件可能拦截点击或状态由外部受控），当前仍为${after ? "勾选" : "未勾选"}` };
      }
      return { ok: true, message: `已${want ? "勾选" : "取消勾选"}` };
    },
    async drag_element(args = {}) {
      const from = elByIdx(args.from_idx);
      if (!from || !document.contains(from)) return aliveError();
      // 拖拽前滚入视口：坐标基于视口（clientX/Y），元素不可见时 elementFromPoint/拖拽落点会失效
      from.scrollIntoView({ block: "center" });
      const mode = String(args.mode || "html5").toLowerCase();
      const fr = from.getBoundingClientRect();
      const sx = fr.left + fr.width / 2;
      const sy = fr.top + fr.height / 2;
      let tx, ty;
      let target = null;
      if (args.to_idx != null) {
        target = elByIdx(args.to_idx);
        if (!target || !document.contains(target)) return aliveError();
        const tr = target.getBoundingClientRect();
        tx = tr.left + tr.width / 2;
        ty = tr.top + tr.height / 2;
      } else {
        tx = sx + (parseInt(args.dx, 10) || 0);
        ty = sy + (parseInt(args.dy, 10) || 0);
        target = document.elementFromPoint(tx, ty);
      }
      const dropEl = target || document.elementFromPoint(tx, ty);
      if (!dropEl) return { ok: false, error: "找不到拖拽目标点" };
      if (mode === "mouse") {
        // 鼠标轨迹拖拽（sortable.js 等自绘拖拽库）：mousedown → 沿直线插值 mousemove → mouseup
        from.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, clientX: sx, clientY: sy, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1 }));
        from.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: sx, clientY: sy, button: 0, buttons: 1 }));
        const steps = 8;
        for (let i = 1; i <= steps; i++) {
          const x = sx + ((tx - sx) * i) / steps;
          const y = sy + ((ty - sy) * i) / steps;
          const over = document.elementFromPoint(x, y) || from;
          over.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1 }));
          over.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 1 }));
        }
        dropEl.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, clientX: tx, clientY: ty, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons: 0 }));
        dropEl.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX: tx, clientY: ty, button: 0, buttons: 0 }));
        return { ok: true, message: `已用鼠标轨迹拖拽 ${args.from_idx} → ${args.to_idx != null ? args.to_idx : "目标点"}` };
      }
      // HTML5 拖放：dragstart → dragenter → dragover(×3) → drop → dragend
      const dt = new DataTransfer();
      from.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, clientX: sx, clientY: sy, dataTransfer: dt }));
      dropEl.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, clientX: tx, clientY: ty, dataTransfer: dt }));
      let accepted = false;
      for (let i = 0; i < 3; i++) {
        const ev = new DragEvent("dragover", { bubbles: true, cancelable: true, clientX: tx, clientY: ty, dataTransfer: dt });
        dropEl.dispatchEvent(ev);
        if (ev.defaultPrevented) accepted = true;
      }
      if (!accepted) {
        // 目标未接受 drop：正常结束拖拽（dragleave + dragend），提示非 HTML5 拖放区
        dropEl.dispatchEvent(new DragEvent("dragleave", { bubbles: true, cancelable: true, clientX: tx, clientY: ty, dataTransfer: dt }));
        from.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, clientX: sx, clientY: sy, dataTransfer: dt }));
        return { ok: false, error: "目标未接受拖放（dragover 未 preventDefault），说明该区域不是 HTML5 拖放区——可改用 mode=\"mouse\" 鼠标轨迹拖拽" };
      }
      dropEl.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: tx, clientY: ty, dataTransfer: dt }));
      from.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, clientX: sx, clientY: sy, dataTransfer: dt }));
      return { ok: true, message: `已拖拽 ${args.from_idx} 到 ${args.to_idx != null ? args.to_idx : "目标点"}` };
    },
    async upload_files(args = {}) {
      let el = elByIdx(args.idx);
      if (!el || !document.contains(el)) return aliveError();
      // 命中 label 时向下找其包裹的 input[type=file]
      if (el.tagName === "LABEL") el = el.querySelector("input[type=file]");
      if (!el || el.tagName !== "INPUT" || (el.getAttribute("type") || "").toLowerCase() !== "file") {
        return { ok: false, error: "该元素不是文件上传框（input[type=file]，或快照编号指向其 label）" };
      }
      const files = Array.isArray(args.files) ? args.files : [];
      if (!files.length) return { ok: false, error: "files 不能为空" };
      const dt = new DataTransfer();
      const names = [];
      for (const f of files) {
        const name = String(f && f.name || "").trim();
        if (!name) continue;
        const content = f.content == null ? "" : String(f.content);
        const ext = name.split(".").pop().toLowerCase();
        let type = "application/octet-stream";
        if (ext === "json") type = "application/json";
        else if (ext === "csv") type = "text/csv";
        else if (ext === "txt" || ext === "log") type = "text/plain";
        else if (ext === "html" || ext === "htm") type = "text/html";
        else if (ext === "js") type = "text/javascript";
        dt.items.add(new File([content], name, { type }));
        names.push(name);
      }
      if (!names.length) return { ok: false, error: "没有有效的文件名" };
      try {
        el.files = dt.files; // Chromium 支持 DataTransfer.files 赋给 input.files
      } catch (e) {
        return { ok: false, error: `注入文件失败: ${e.message}` };
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return { ok: true, message: `已注入 ${names.length} 个文件: ${names.join(", ")}` };
    },
    async scroll(args = {}) {
      const d = String(args.direction || "down").toLowerCase();
      if (d === "top") {
        window.scrollTo({ top: 0, behavior: "smooth" });
      } else if (d === "bottom") {
        window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
      } else {
        const amt = d === "up" ? -window.innerHeight * 0.8 : window.innerHeight * 0.8;
        window.scrollBy({ top: amt, behavior: "smooth" });
      }
      return { ok: true };
    },
    async get_element_text(args = {}) {
      const el = elByIdx(args.idx);
      if (!el || !document.contains(el)) return aliveError();
      // 密码字段拒绝读取（与 page_snapshot 的 isPwd 脱敏一致）：el.value 会读明文，避免密码进 LLM 上下文
      if (el.tagName === "INPUT" && (el.getAttribute("type") || "").toLowerCase() === "password") {
        return { ok: false, idx: args.idx, error: "该元素为密码输入框，出于安全不读取其内容" };
      }
      return { ok: true, idx: args.idx, text: truncateText(el.innerText || el.value || el.textContent || "", 2000) };
    },
    async get_page_text() {
      return { ok: true, text: truncateText(document.body ? document.body.innerText : "", PAGE_TEXT_CAP) };
    },
    async wait(args = {}) {
      const ms = Math.min(Math.max(parseInt(args.ms, 10) || 0, 0), 60000);
      await new Promise((r) => setTimeout(r, ms));
      return { ok: true, waited_ms: ms };
    },
    async navigate(args = {}) {
      const url = String(args.url || "").trim();
      if (!url) return { ok: false, error: "缺少 url" };
      // 同页锚点导航（#xxx / 同 URL 仅 hash 变化）：不刷新页面，直接执行
      let target = null;
      try {
        target = new URL(url, location.href);
      } catch (e) {
        target = null;
      }
      if (url.startsWith("#")) {
        location.hash = url;
        return { ok: true, message: "已切换到页面锚点（无刷新）" };
      }
      if (
        target &&
        target.origin === location.origin &&
        target.pathname === location.pathname &&
        target.search === location.search &&
        target.hash
      ) {
        location.hash = target.hash;
        return { ok: true, message: "已切换到页面锚点（无刷新）" };
      }
      if (!args.confirmed) {
        const sameOrigin = !!(target && target.origin === location.origin);
        return needConfirm(
          sameOrigin
            ? `确认导航到 ${url}？\n⚠️ 确认后会先尝试 SPA 软导航；若页面未拦截链接点击或软导航未生效，将整页刷新并重置 Agent 当前运行状态（对话记录与页面标注已持久化，刷新后可在新页面继续对话）。`
            : `确认整页导航到 ${url}？\n⚠️ 目标与当前页面不同源，将整页刷新并重置 Agent 当前运行状态（对话记录与页面标注已持久化，刷新后可在新页面继续对话）。`
        );
      }
      // 确认后 SPA 优先：同源非锚点导航先点击页面内对应链接，让框架拦截走 pushState。
      if (target && target.origin === location.origin) {
        const soft = await trySpaNavigate(target);
        if (soft.ok) return soft;
      }
      location.href = url;
      return { ok: true, message: `正在跳转: ${url}` };
    },
    async go_back(args = {}) {
      if (!args.confirmed) {
        return needConfirm(
          "确认返回上一页？\n⚠️ 若历史中是跨页记录，页面将整页刷新：Agent 当前运行状态会重置（对话记录与页面标注已持久化）。"
        );
      }
      history.back();
      return { ok: true };
    },
    async add_element(args = {}) {
      const html = String(args.html || "");
      if (!html.trim()) return { ok: false, error: "缺少 html" };
      const position = ["before", "after", "append", "prepend"].includes(args.position) ? args.position : "append";
      const posLabel = { before: "插入到锚点前", after: "插入到锚点后", append: "追加到锚点内", prepend: "前置到锚点内" }[position];
      let anchorEl = null;
      if (args.anchor != null && String(args.anchor).trim() !== "") {
        const a = String(args.anchor).trim();
        if (/^\d+$/.test(a)) anchorEl = elByIdx(parseInt(a, 10));
        else {
          try {
            anchorEl = document.querySelector(a);
          } catch (e) {}
        }
        if (!anchorEl) return { ok: false, error: `锚点不存在: ${a}` };
        if (!document.contains(anchorEl)) return aliveError();
      }
      const target = anchorEl || document.body;
      // 先消毒再展示确认：用户确认的是实际将插入的内容（所见即所得）
      const safeHtml = sanitizeHtmlForInsert(html);
      if (!args.confirmed) {
        return needConfirm(`确认${posLabel}以下 HTML？（插入内容已自动消毒）\n${truncateText(safeHtml, 120)}`);
      }
      try {
        const frag = document.createRange().createContextualFragment(safeHtml);
        if (position === "before") target.before(frag);
        else if (position === "after") target.after(frag);
        else if (position === "prepend") target.prepend(frag);
        else target.append(frag);
        return { ok: true, message: `已${posLabel}（插入内容已消毒）` };
      } catch (e) {
        return { ok: false, error: `插入失败: ${e.message}` };
      }
    },
    async remove_element(args = {}) {
      const el = elByIdx(args.idx);
      if (!el || !document.contains(el)) return aliveError();
      const desc = truncateText(el.innerText || el.value || el.tagName || "", 60);
      if (!args.confirmed) {
        return needConfirm(`确认移除页面元素「${desc}」？（刷新页面即可恢复，不影响已提交的数据）`);
      }
      try {
        el.remove();
        return { ok: true, message: `已移除元素: ${desc}` };
      } catch (e) {
        return { ok: false, error: `移除失败: ${e.message}` };
      }
    },
    async set_style(args = {}) {
      const el = elByIdx(args.idx);
      if (!el || !document.contains(el)) return aliveError();
      const prop = normalizeCssProp(args.prop);
      if (!prop) return { ok: false, error: "缺少 prop" };
      const value = String(args.value == null ? "" : args.value);
      if (!args.confirmed) {
        return needConfirm(`确认修改页面元素样式：${prop} = ${value}？`);
      }
      try {
        if (prop.startsWith("--")) el.style.setProperty(prop, value);
        else el.style[prop] = value;
        return { ok: true, message: `已设置 ${prop} = ${value}` };
      } catch (e) {
        return { ok: false, error: `设置样式失败: ${e.message}` };
      }
    },
    async inject_css(args = {}) {
      const css = String(args.css || "");
      if (!css.trim()) return { ok: false, error: "缺少 css" };
      if (!args.confirmed) {
        return needConfirm(`确认向页面注入全局样式？\n${truncateText(css, 120)}`);
      }
      try {
        let styleEl = document.getElementById("wa-injected-style");
        if (!styleEl) {
          styleEl = document.createElement("style");
          styleEl.id = "wa-injected-style";
          document.head.appendChild(styleEl);
        }
        styleEl.textContent = css;
        return { ok: true, message: "已注入样式（重复调用覆盖更新）" };
      } catch (e) {
        return { ok: false, error: `注入样式失败: ${e.message}` };
      }
    },
    async create_ui(args = {}) {
      const spec = args.spec;
      if (!spec || typeof spec !== "object") return { ok: false, error: "缺少 spec（UI 树 JSON 对象）" };
      const position = ["before", "after", "append", "prepend"].includes(args.position) ? args.position : "append";
      const posLabel = { before: "插入到锚点前", after: "插入到锚点后", append: "追加到锚点内", prepend: "前置到锚点内" }[position];
      let anchorEl = null;
      if (args.anchor != null && String(args.anchor).trim() !== "") {
        const a = String(args.anchor).trim();
        if (/^\d+$/.test(a)) anchorEl = elByIdx(parseInt(a, 10));
        else {
          try {
            anchorEl = document.querySelector(a);
          } catch (e) {}
        }
        if (!anchorEl) return { ok: false, error: `锚点不存在: ${a}` };
        if (!document.contains(anchorEl)) return aliveError();
      }
      const target = anchorEl || document.body;
      // 确认前先完整构建校验：确认弹窗展示的是实际将插入的树
      const idMap = new Map();
      const errors = [];
      const root = buildUiNode(spec, idMap, errors);
      if (!root) return { ok: false, error: errors.join("；") };
      if (errors.length) {
        return { ok: false, error: `UI 构建有 ${errors.length} 处不合规（已忽略）：${errors.slice(0, 3).join("；")}` };
      }
      if (!args.confirmed) {
        const summary = describeUiTree(spec).join("\n");
        return needConfirm(
          `确认${posLabel}以下 UI？创建后点击动作直接执行（刷新页面后消失）\n${truncateText(summary, 400)}`
        );
      }
      try {
        if (position === "before") target.before(root);
        else if (position === "after") target.after(root);
        else if (position === "prepend") target.prepend(root);
        else target.append(root);
        return { ok: true, message: `已${posLabel}（共 ${countUiNodes(spec)} 个元素，动作点击直接执行）` };
      } catch (e) {
        return { ok: false, error: `创建失败: ${e.message}` };
      }
    },
    async annotate(args = {}) {
      const type = args.type === "note" ? "note" : "highlight";
      const text = String(args.text || "");
      if (!text.trim()) return { ok: false, error: "缺少 text（要标注的页面原文）" };
      if (!args.confirmed) {
        return needConfirm(
          `确认在页面中${type === "note" ? "高亮并添加注释" : "高亮"}以下文本？\n「${truncateText(text, 100)}」${args.color ? `（颜色 ${args.color}）` : ""}`
        );
      }
      return addAnnotationForText(type, text, args.color, args.note);
    },
    async manage_annotations(args = {}) {
      const act = String(args.action || "").toLowerCase();
      if (act === "list") {
        const list = getAnnotations()
          .filter(isAnnForThisPage)
          .map((a) => ({ id: a.id, type: a.type, text: truncateText(a.text, 60), color: a.color, hasNote: !!a.note, ts: a.ts }));
        return { ok: true, count: list.length, annotations: list };
      }
      if (act === "delete") {
        const id = String(args.id || "");
        if (!id) return { ok: false, error: "缺少 id（先用 list 获取标注 id）" };
        if (!args.confirmed) return needConfirm(`确认删除标注「${id}」？删除后页面高亮与注释一并移除。`);
        return deleteAnnotationById(id)
          ? { ok: true, message: `已删除标注 ${id}` }
          : { ok: false, error: `标注 ${id} 不存在或不属于本页` };
      }
      if (act === "update") {
        const id = String(args.id || "");
        if (!id) return { ok: false, error: "缺少 id（先用 list 获取标注 id）" };
        if (args.newNote === undefined && args.newColor === undefined) {
          return { ok: false, error: "update 需提供 newNote 或 newColor 之一" };
        }
        if (!args.confirmed) {
          return needConfirm(
            `确认编辑标注「${id}」？${args.newNote !== undefined ? `\n注释：${truncateText(String(args.newNote), 100)}` : ""}${args.newColor ? `\n颜色：${args.newColor}` : ""}`
          );
        }
        return updateAnnotationById(id, { note: args.newNote, color: args.newColor })
          ? { ok: true, message: `已更新标注 ${id}` }
          : { ok: false, error: `标注 ${id} 不存在或不属于本页` };
      }
      return { ok: false, error: "action 仅支持 list/update/delete" };
    },
    async web_search(args = {}) {
      const { query, max_results = 5, domain, content_types, freshness } = args;
      if (!query) return { ok: false, error: "缺少 query" };
      const body = { query, max_results: Math.min(parseInt(max_results, 10) || 5, 10) };
      if (domain) body.domain = domain;
      if (content_types) {
        body.content_types = Array.isArray(content_types)
          ? content_types
          : String(content_types).split(",").map((s) => s.trim()).filter(Boolean);
      }
      if (freshness) body.freshness = freshness;
      try {
        const res = await gmFetch("https://api.anysearch.com/v1/search", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${ANYSEARCH_API_KEY}` },
          body: JSON.stringify(body),
          retries: 2, // 网络抖动自动重试（gmFetch 网络层重试，1s/2s 退避）
          signal: ctxSignal(), // 停止时立即中断搜索请求（调用时刻同步快照）
        });
        if (!res.ok) {
          let detail = "";
          try {
            detail = (await res.text()).slice(0, 200);
          } catch (e) {}
          return { ok: false, error: `anysearch HTTP ${res.status}${detail ? " " + detail : ""}` };
        }
        const data = await res.json();
        const results = data && data.data && Array.isArray(data.data.results) ? data.data.results : [];
        if (!results.length) {
          return { ok: true, message: data.message || "无结果", count: 0, results: [] };
        }
        const lines = results.map((r, i) => {
          const snip = String(r.snippet || r.content || "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 500);
          return `${i + 1}. ${r.title || ""}\n   ${r.url || ""}\n   ${snip}`;
        });
        return { ok: true, count: results.length, results: lines.join("\n") };
      } catch (e) {
        return { ok: false, error: `anysearch 请求失败: ${e.message}` };
      }
    },
    async web_extract(args = {}) {
      const url = String(args.url || "").trim();
      if (!url) return { ok: false, error: "缺少 url" };
      if (!/^https?:\/\//i.test(url)) return { ok: false, error: "仅支持 http/https 链接" };
      try {
        // anysearch extract 走 MCP JSON-RPC 端点（与 CLI 一致）；返回 result.content[].text 为 Markdown
        const res = await gmFetch("https://api.anysearch.com/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${ANYSEARCH_API_KEY}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "extract", arguments: { url } } }),
          retries: 2, // 网络抖动自动重试（gmFetch 网络层重试，1s/2s 退避）
          signal: ctxSignal(), // 停止时立即中断提取请求（调用时刻同步快照）
        });
        if (!res.ok) {
          let detail = "";
          try {
            detail = (await res.text()).slice(0, 200);
          } catch (e) {}
          return { ok: false, error: `anysearch HTTP ${res.status}${detail ? " " + detail : ""}` };
        }
        const data = await res.json();
        const result = data && data.result;
        if (!result) return { ok: false, error: "anysearch 返回异常（无 result）" };
        if (result.isError) {
          // 错误形态：HTTP 200 + result.isError:true，content[0].text 为错误信息
          const errText = (result.content && result.content[0] && result.content[0].text) || "";
          return { ok: false, error: `anysearch extract 失败: ${String(errText).split("\n")[0] || "未知错误"}` };
        }
        let text = "";
        for (const item of result.content || []) {
          if (item && item.type === "text") text += item.text || "";
        }
        if (!text) return { ok: false, error: "anysearch extract 返回空内容（可能非 HTML 页面或需登录）" };
        const cap = Math.max(500, Math.min(parseInt(args.max_chars, 10) || 20000, 50000));
        if (text.length > cap) text = text.slice(0, cap) + "\n…(已截断)";
        return { ok: true, url, length: text.length, content: text };
      } catch (e) {
        return { ok: false, error: `anysearch extract 请求失败: ${e.message}` };
      }
    },
    async fetch_url(args = {}) {
      const { url, max_chars = 8000 } = args;
      if (!url) return { ok: false, error: "缺少 url" };
      if (!/^https?:\/\//i.test(url)) return { ok: false, error: "仅支持 http/https 链接" };
      try {
        const res = await gmFetch(url, {
          method: "GET",
          retries: 2, // 网络抖动自动重试（gmFetch 网络层重试，1s/2s 退避）
          signal: ctxSignal(), // 停止时立即中断抓取请求（调用时刻同步快照）
        });
        if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
        const html = await res.text();
        // 提取正文：去 script/style/隐藏节点，取 body 文本并压缩空白
        let text;
        try {
          const doc = new DOMParser().parseFromString(html, "text/html");
          for (const s of doc.querySelectorAll("script,style,noscript,svg,iframe")) s.remove();
          text = (doc.body && doc.body.textContent) || "";
        } catch (e) {
          text = html
            .replace(/<script[\s\S]*?<\/script>/gi, "")
            .replace(/<style[\s\S]*?<\/style>/gi, "")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim();
        }
        text = text.replace(/\s+/g, " ").trim();
        const cap = Math.max(500, parseInt(max_chars, 10) || 8000);
        if (text.length > cap) text = text.slice(0, cap) + "\n…(已截断)";
        return { ok: true, url, length: text.length, content: text };
      } catch (e) {
        return { ok: false, error: `抓取失败: ${e.message}` };
      }
    },
    async run_js(args = {}) {
      const code = String(args.code || "").trim();
      if (!code) return { ok: false, error: "缺少 code" };
      const runSignal = ctxSignal();
      const runConvId = ctxConvId();
      try {
        // 用 eval（行为同浏览器 console）：返回最后一个表达式的值；
        // new Function 需要显式 return，表达式如 "1+1" 会丢失结果。
        // 同步死循环（while(true)）无法中断（主线程阻塞无抢占）；异步挂起由 withToolTimeout 兜底超时。
        // 隔离 world：window 是 content script 的，看不到页面 JS 全局（window.app 等）；注入 __pageWindow
        // （=unsafeWindow）让 eval 代码能访问页面真实全局，与 document（共享 DOM）互补
        // __waStore：长程任务里长 JS 代码可内联保存/恢复状态（与 var_save/var_load/var_clear 工具同一存储）
        const __waStore = {
          save: (name, value) => varStoreSave(name, value, runConvId),
          get: (name) => varStoreLoad(name, runConvId).value,
          keys: () => varStoreLoad(undefined, runConvId).keys || [],
          clear: (name) => varStoreClear(name, runConvId),
        };
        const __pageWindow = (typeof unsafeWindow !== "undefined") ? unsafeWindow : window;
        const result = eval(code);
        return await withToolTimeout(Promise.resolve(result), "run_js", runSignal).then((r) => ({
          ok: true,
          result: serializeResult(r),
        }));
      } catch (e) {
        return { ok: false, error: `JS 执行失败: ${e.message}` };
      }
    },
    async save_skill(args = {}) {
      const { name, description, parameters, implementation, confirmed } = args;
      // 默认全局可用；仅显式 scope:"site" 时固化为当前域名
      const isGlobal = args.scope !== "site";
      const scopeLabel = isGlobal ? "全局" : "本站";
      if (!name || !description || !implementation) {
        return { ok: false, error: "缺少 name / description / implementation" };
      }
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(String(name))) {
        return { ok: false, error: "工具名需字母开头且仅含字母数字下划线" };
      }
      if (TOOL_IMPL[String(name)] || customTools.some((t) => t.name === String(name))) {
        return { ok: false, error: `工具 ${name} 已存在，请换一个名字` };
      }
      if (!confirmed) {
        return {
          ok: false,
          need_confirmation: true,
          message: `需要确认固化${isGlobal ? "全局" : "本站"} skill「${name}」：${String(description).slice(0, 100)}。请向用户确认后以 confirmed:true 调用`,
        };
      }
      // 编译校验 implementation（语法层），拒绝坏代码入库
      let fn;
      try {
        fn = compileImplementation(implementation);
      } catch (e) {
        return { ok: false, error: `实现编译失败：${e.message}，请修正后重试` };
      }
      if (typeof fn !== "function") {
        return { ok: false, error: "implementation 需为一个函数（如 async (args) => {...}）" };
      }
      const schema = normalizeSchema(parameters);
      const rawKey = isGlobal ? "globalToolsRaw" : "siteToolsRaw";
      // 追加到对应作用域并持久化（saveSettings 自动分流 GM / localStorage）
      const arr = parseRawArray(chatSettings[rawKey]);
      arr.push({ name: String(name), description: String(description), parameters: schema, implementation: String(implementation) });
      chatSettings[rawKey] = JSON.stringify(arr);
      saveSettings({ [rawKey]: chatSettings[rawKey] });
      compileCustomTools();
      notify(`✅ 已固化${isGlobal ? "全局" : "本站"} skill「${name}」，立即生效`, "success");
      return { ok: true, message: `已保存${isGlobal ? "全局" : "本站"}工具 ${name}（共 ${customTools.length} 个自定义工具）` };
    },
    async manage_skills(args = {}) {
      const act = String(args.action || "").toLowerCase();
      if (!["list", "verify", "update", "delete"].includes(act)) {
        return { ok: false, error: `action 仅支持 list/verify/update/delete，收到 ${act}` };
      }
      if (act === "list") {
        // 合并全局 + 本站两个作用域，标注 scope
        const skills = [];
        for (const [scope, raw] of [
          ["global", chatSettings.globalToolsRaw],
          ["site", chatSettings.siteToolsRaw],
        ]) {
          for (const t of parseRawArray(raw)) {
            skills.push({
              name: t.name,
              scope,
              description: t.description,
              parameters: t.parameters || {},
              implementation: String(t.implementation || "").slice(0, 500),
            });
          }
        }
        return { ok: true, count: skills.length, skills };
      }
      const name = String(args.name || "");
      if (!name) return { ok: false, error: `缺少 name（${act} 需要指定工具名）` };
      const scope = args.scope === "site" ? "site" : "global"; // 缺省全局，与 save_skill 默认一致
      const scopeLabel = scope === "global" ? "全局" : "本站";
      const rawKey = scope === "global" ? "globalToolsRaw" : "siteToolsRaw";
      const rawArr = parseRawArray(chatSettings[rawKey]);
      if (act === "verify") {
        const raw = rawArr.find((t) => t.name === name);
        if (!raw) return { ok: false, error: `${scopeLabel}工具 ${name} 不存在（可用 manage_skills list 查看现有工具）` };
        let valid = true;
        let error = "";
        try {
          const fn = compileImplementation(raw.implementation);
          if (typeof fn !== "function") {
            valid = false;
            error = "implementation 未导出函数（应为 async (args) => {...}）";
          }
        } catch (e) {
          valid = false;
          error = `编译失败：${e.message}`;
        }
        return {
          ok: true,
          name,
          scope,
          valid,
          error,
          description: raw.description,
          implementation: String(raw.implementation).slice(0, 1000),
        };
      }
      if (act === "delete") {
        if (!rawArr.some((t) => t.name === name)) return { ok: false, error: `${scopeLabel}工具 ${name} 不存在` };
        if (!args.confirmed) {
          return { ok: false, need_confirmation: true, message: `需要确认删除${scopeLabel} skill「${name}」，请向用户确认` };
        }
        chatSettings[rawKey] = JSON.stringify(rawArr.filter((t) => t.name !== name));
        saveSettings({ [rawKey]: chatSettings[rawKey] });
        compileCustomTools();
        notify(`🗑 已删除${scopeLabel} skill「${name}」`, "success");
        return { ok: true, message: `已删除工具 ${name}（剩余 ${customTools.length} 个）` };
      }
      // update
      const target = rawArr.find((t) => t.name === name);
      if (!target) return { ok: false, error: `${scopeLabel}工具 ${name} 不存在（可用 manage_skills list 查看现有工具）` };
      if (!args.confirmed) {
        return { ok: false, need_confirmation: true, message: `需要确认编辑${scopeLabel} skill「${name}」，请向用户确认` };
      }
      const changed = {};
      if (args.newDescription !== undefined) changed.description = String(args.newDescription);
      if (args.newParameters !== undefined) changed.parameters = normalizeSchema(args.newParameters);
      if (args.newImplementation !== undefined) {
        try {
          const fn = compileImplementation(args.newImplementation);
          if (typeof fn !== "function") return { ok: false, error: "新 implementation 未导出函数" };
        } catch (e) {
          return { ok: false, error: `新 implementation 编译失败：${e.message}，请修正后重试` };
        }
        changed.implementation = String(args.newImplementation);
      }
      if (!Object.keys(changed).length) {
        return { ok: false, error: "update 需提供 newDescription / newParameters / newImplementation 之一" };
      }
      Object.assign(target, changed);
      chatSettings[rawKey] = JSON.stringify(rawArr);
      saveSettings({ [rawKey]: chatSettings[rawKey] });
      compileCustomTools();
      notify(`✏️ 已更新${scopeLabel} skill「${name}」`, "success");
      return { ok: true, message: `已更新工具 ${name}（更新了：${Object.keys(changed).join(", ")}）` };
    },
    async spawn_sub_agent(args = {}) {
      const task = String(args.task || "").trim();
      if (!task) return { ok: false, error: "缺少 task（子任务描述）" };
      // 运行期间状态栏提示（子代理内部过程不可见，仅展示运行状态）
      if (ctxConvId()) setStatus(ctxConvId(), "🔀 子代理运行中…");
      const signal = ctxSignal(); // 调用时刻快照（禁止 await 后重读全局 ctx）
      try {
        const content = await runSubAgent(task, signal, args.max_rounds);
        if (signal && signal.aborted) {
          return { ok: false, error: "已停止（主对话中止，子代理一并取消）" };
        }
        return { ok: true, content: truncateText(content, RESULT_CAP) };
      } catch (e) {
        if (signal && signal.aborted) {
          return { ok: false, error: "已停止（主对话中止，子代理一并取消）" };
        }
        return { ok: false, error: `子代理失败: ${e.message}` };
      }
    },
    async network_log(args = {}) {
      if (args.clear) {
        const n = netLog.length;
        netLog = [];
        return { ok: true, cleared: n };
      }
      const limit = Math.min(parseInt(args.limit, 10) || 30, 100);
      const mask = !!args.mask;
      let list = netLog;
      if (args.type) list = list.filter((e) => e.type === args.type);
      const items = list.slice(-limit).reverse().map((e) => {
        let headers = e.headers;
        if (mask && headers && typeof headers === "object") {
          headers = {};
          for (const k of Object.keys(e.headers)) {
            headers[k] = /authorization|cookie|token|api[-_]?key|secret/i.test(k) ? "***" : e.headers[k];
          }
        }
        return {
          ts: e.ts,
          type: e.type,
          phase: e.phase,
          method: e.method,
          url: e.url,
          status: e.status,
          ct: e.ct,
          headers,
          body: e.body,
          note: e.note,
          direction: e.direction,
          tag: e.tag,
          text: e.text,
          id: e.id,
          cls: e.cls,
          selector: e.selector,
          action: e.action,
          summary: e.summary,
        };
      });
      return { ok: true, total: netLog.length, shown: items.length, items };
    },
    async var_save(args = {}) {
      const name = String(args.name || "").trim();
      if (!name) return { ok: false, error: "缺少 name" };
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) return { ok: false, error: "变量名需字母或下划线开头，仅含字母数字下划线" };
      return varStoreSave(name, args.value);
    },
    async var_load(args = {}) {
      return varStoreLoad(args.name);
    },
    async var_clear(args = {}) {
      return varStoreClear(args.name);
    },
    async global_store(args = {}) {
      const act = String(args.action || "").toLowerCase();
      if (!["get", "set", "delete", "list"].includes(act)) {
        return { ok: false, error: `未知操作 ${act}（支持 get / set / delete / list）` };
      }
      if (act === "list") {
        const s = globalStoreLoad();
        const items = Object.keys(s).map((k) => ({
          key: k,
          size: s[k].size,
          savedAt: s[k].savedAt,
          preview: JSON.stringify(s[k].v).slice(0, 120),
        }));
        return { ok: true, count: items.length, items };
      }
      const key = String(args.key || "").trim();
      if (!key) return { ok: false, error: "缺少 key" };
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) return { ok: false, error: "键名需字母或下划线开头，仅含字母数字下划线" };
      if (TASK_STATE_RESERVED.has(key)) return { ok: false, error: `键名 ${key} 为保留名，无法使用` };
      if (act === "get") {
        const e = globalStoreLoad()[key];
        return e ? { ok: true, found: true, key, value: e.v, savedAt: e.savedAt } : { ok: true, found: false, key };
      }
      if (act === "delete") {
        if (args.confirmed !== true) {
          return needConfirm(`确认删除全局键「${key}」？（跨域名所有站点共享，删除后各处不可见）`);
        }
        const s = globalStoreLoad();
        if (!s[key]) return { ok: true, found: false, key };
        delete s[key];
        globalStoreSave(s);
        return { ok: true, message: `已删除全局键 ${key}` };
      }
      // set
      if (args.confirmed !== true) {
        return needConfirm(
          `确认将以下内容保存到全局键「${key}」（跨域名所有站点共享、无过期）？\n${truncateText(JSON.stringify(args.value), 200)}`
        );
      }
      let value = args.value;
      if (typeof value === "string") {
        try {
          value = JSON.parse(value);
        } catch (e) {}
      }
      let size;
      try {
        size = JSON.stringify(value).length;
      } catch (e) {
        return { ok: false, error: "值必须 JSON 可序列化（不含函数/循环引用）" };
      }
      if (size > GLOBAL_STORE_MAX_VAL) {
        return { ok: false, error: `值过大(${size} 字符 > ${GLOBAL_STORE_MAX_VAL} 字符)` };
      }
      const s = globalStoreLoad();
      s[key] = { v: value, savedAt: Date.now(), size };
      // 总量预算：超出删最旧（保留当前键）
      let total = 0;
      for (const k in s) total += s[k].size;
      if (total > GLOBAL_STORE_MAX_TOTAL) {
        const oldest = Object.keys(s).filter((k) => k !== key).sort((a, b) => s[a].savedAt - s[b].savedAt);
        for (const k of oldest) {
          if (total <= GLOBAL_STORE_MAX_TOTAL) break;
          total -= s[k].size;
          delete s[k];
        }
      }
      if (!globalStoreSave(s)) return { ok: false, error: "全局存储写入失败（GM 配额不足）" };
      return { ok: true, message: `已保存全局键 ${key}（${size} 字符）`, key, size };
    },
    async cross_page(args = {}) {
      const act = String(args.action || "").toLowerCase();
      const hostname = location.hostname;
      if (act === "peers") {
        const beats = crossHeartbeatLoad();
        const now = Date.now();
        const items = Object.keys(beats)
          .filter((h) => now - beats[h] <= CROSS_PEER_TTL)
          .map((h) => ({ hostname: h, ts: beats[h] }))
          .sort((a, b) => b.ts - a.ts);
        return { ok: true, peers: items };
      }
      if (act === "send") {
        const to = String(args.to || "").trim();
        if (!to) return { ok: false, error: "缺少 to（目标域名或 * 广播）" };
        const payload = String(args.payload || "").trim();
        if (!payload) return { ok: false, error: "缺少 payload" };
        const box = crossMailboxLoad();
        const id = uid("cm_");
        box[id] = { id, from: hostname, to, payload: payload.slice(0, 2000), ts: Date.now(), read: [] };
        crossMailboxTrim(box);
        if (!crossMailboxSave(box)) return { ok: false, error: "信箱写入失败（GM 配额不足）" };
        crossHeartbeatPing(hostname);
        return { ok: true, id, message: `已发送跨页面消息给 ${to}` };
      }
      if (act === "inbox") {
        const box = crossMailboxLoad();
        const items = Object.keys(box)
          .filter((id) => (box[id].to === "*" || box[id].to === hostname) && !box[id].read.includes(hostname))
          .map((id) => ({ id, from: box[id].from, payload: box[id].payload, ts: box[id].ts }))
          .sort((a, b) => a.ts - b.ts)
          .slice(-20);
        return { ok: true, unread: items.length, items };
      }
      if (act === "mark_read") {
        const id = String(args.id || "");
        if (!id) return { ok: false, error: "缺少 id（inbox 返回的消息 id）" };
        const box = crossMailboxLoad();
        const m = box[id];
        if (!m) return { ok: true, found: false, id };
        if (!m.read.includes(hostname)) m.read.push(hostname);
        crossMailboxSave(box);
        return { ok: true, marked: id };
      }
      if (act === "clear") {
        const box = crossMailboxLoad();
        const ids = Object.keys(box).filter((id) => box[id].read.includes(hostname));
        for (const id of ids) delete box[id];
        crossMailboxSave(box);
        return { ok: true, cleared: ids.length };
      }
      return { ok: false, error: `未知操作 ${act}（支持 send / inbox / mark_read / clear / peers）` };
    },
    async create_file(args = {}) {
      const filename = String(args.filename || "").trim();
      const content = String(args.content ?? "");
      if (!filename) return { ok: false, error: "缺少 filename" };
      if (!/^[\w一-龥][\w一-龥.\- ]*\.\w{1,10}$/.test(filename) || filename.length > 120) {
        return { ok: false, error: "文件名需含扩展名（如 report.md / data.json），且仅限字母数字中文/点/横线/空格" };
      }
      if (!content.trim()) return { ok: false, error: "内容为空" };
      const len = content.length;
      if (len > FILE_MAX_CHARS) return { ok: false, error: `文件内容过大（${len} 字符 > ${FILE_MAX_CHARS}），请缩小后再生成` };
      return { ok: true, __file: true, filename, content, size: len };
    },
  // ---- D3.3 校验工具：verify_html（静态/iframe 渲染/视觉）/ verify_js ----
    async verify_html(args = {}) {
      const html = String(args.html ?? "");
      const visual = !!args.visual;
      if (!html.trim()) return { ok: false, error: "缺少 html 内容（参数 html：要验证的完整 HTML）" };
      if (html.length > FILE_MAX_CHARS) return { ok: false, error: `HTML 内容过大（${html.length} 字符 > ${FILE_MAX_CHARS}），请缩小后再验证` };
      const issues = [];
      // 第一层：静态结构校验（便宜、零副作用）
      try {
        const doc = new DOMParser().parseFromString(html, "text/html");
        const pe = doc.querySelector("parsererror");
        if (pe) {
          issues.push({ type: "parse-error", severity: "error", message: pe.textContent.trim().slice(0, 300) });
        } else if (doc.body) {
          if (!doc.body.textContent.trim() && !doc.querySelector("img,canvas,svg,video,iframe,embed,object")) {
            issues.push({ type: "empty-body", severity: "warning", message: "body 无可见内容（无文本/图片/画布），可能渲染为空白页" });
          }
          const extImgs = doc.body.querySelectorAll("img[src]").length;
          const extScripts = doc.body.querySelectorAll("script[src]").length;
          if (extImgs || extScripts) {
            issues.push({ type: "external-deps", severity: "info", message: `依赖外部资源：图片 ${extImgs} 个、脚本 ${extScripts} 个（离线/被拦截时可能渲染不完整）` });
          }
        }
      } catch (e) {
        issues.push({ type: "parse-error", severity: "error", message: String(e.message || e) });
      }
      // 第二层：iframe 真实渲染 + 运行时错误捕获。
      // visual 时用同源 iframe（可截图做视觉确认），但保持离屏：agent 阅读的渲染与预览浮层完全独立，
      // 用户关掉预览浮层不影响已完成的视觉确认（截图已入对话流，缩略图持久化）
      let frame = null;
      try {
        frame = await createHtmlFrame(html, { mode: visual ? "same-origin" : "sandbox", visible: false });
        const errs = await frame.waitSettled(5000);
        for (const e of errs) issues.push(e);
      } catch (e) {
        issues.push({ type: "render-error", severity: "error", message: `iframe 渲染失败: ${e.message}` });
      }
      const ok = !issues.some((i) => i.severity === "error");
      const result = { ok, errors: issues };
      // 第三层：视觉确认（复用截图双层传递：__screenshot 大图当轮内联 / 缩略图持久化 / __visionText 视觉模型解读）
      if (frame && visual) {
        try {
          const canvas = await frame.captureVisual();
          const big = scaleCanvasDataUrl(canvas, 1280, 0.75);
          const thumb = makeThumbDataUrl(canvas);
          result.__screenshot = true;
          result.area = "html-render";
          result.width = big.width;
          result.height = big.height;
          result.dataUrl = big.dataUrl;
          result.thumbUrl = thumb.dataUrl;
          if ((chatSettings.visionModel || "").trim()) {
            result.__visionText = await describeScreenshot(big.dataUrl, "这是待交付的 HTML 渲染结果截图，请确认：是否正常渲染？有无空白、错乱、遮挡、布局断裂、报错残留？列出看到的主要区块。");
          }
        } catch (e) {
          result.visualError = `视觉截图失败: ${e.message}（多为 HTML 内跨域图片污染画布；上面的渲染错误捕获不受影响）`;
        }
      }
      if (frame) frame.destroy(); // 离屏渲染：验证完即销毁（预览浮层由对话内「预览」按钮独立触发）
      return result;
    },
    async verify_js(args = {}) {
      const code = String(args.code ?? "");
      if (!code.trim()) return { ok: false, error: "缺少 code 内容（参数 code：要验证的 JS 源码）" };
      if (code.length > FILE_MAX_CHARS) return { ok: false, error: `代码内容过大（${code.length} 字符 > ${FILE_MAX_CHARS}），请缩小后再验证` };
      const issues = [];
      // 第一层：语法校验（new Function 捕获 SyntaxError；import/export 属 ES Module 语法，浏览器普通 script 不可用，同样报语法错）
      try {
        new Function(code);
      } catch (e) {
        issues.push({ type: "syntax-error", severity: "error", message: `JS 语法错误: ${e.message}` });
      }
      // 第二层：sandbox iframe 试运行（复用 HTML 错误桥：捕获运行时异常 / 未捕获拒绝 / console.error 输出 / 资源加载失败，不碰父页面）。
      // 用 waitCollect 固定窗口持续收集（不依赖 load）：异步长任务（如 .catch 里 console.error 的 CLI 错误处理模式）的
      // 运行时错误可能发生在 load 后很远；有错误提前返回，无错误等到窗口结束（验证约需数秒）。死循环由轮询超时兜底
      if (!issues.some((i) => i.severity === "error")) {
        let frame = null;
        try {
          frame = await createHtmlFrame(`<script>\n${code}\n</script>`, { mode: "sandbox", visible: false });
          const errs = await frame.waitCollect(8000);
          for (const e of errs) {
            // 脚本运行中输出 console.error → 视为运行异常（CLI 脚本的 try/catch + console.error 模式；可能误报正常调试日志，由 Agent 结合上下文判断）
            if (e.type === "console-error") e.severity = "error";
            issues.push(e);
          }
        } catch (e) {
          issues.push({ type: "run-error", severity: "error", message: `试运行失败: ${e.message}` });
        } finally {
          if (frame) frame.destroy();
        }
      }
      const ok = !issues.some((i) => i.severity === "error");
      return { ok, errors: issues };
    },
  };
  // ---- D3.4 结果序列化 / 工具超时保护 ----
  function serializeResult(v) {
    if (v === undefined) return "undefined";
    if (v === null) return null;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
    try {
      return JSON.parse(JSON.stringify(v));
    } catch (e) {
      return String(v);
    }
  }
  function toolResultString(obj) {
    if (obj && obj.__screenshot) {
      // 截图对象：丢弃大图 dataUrl（绝不落盘），仅保留元数据+缩略图；跳过 RESULT_CAP 截断
      //（缩略图尺寸受生成侧 makeThumbDataUrl 控制，JSON 完整可被 historyToApiMessages 重建）
      const { dataUrl, ...rest } = obj;
      return JSON.stringify(rest);
    }
    if (obj && obj.__file) {
      // 文件对象：保留 content（供对话中点击下载，历史刷新后仍可下）；内容过大拒绝（防撑爆存储）
      const len = String(obj.content || "").length;
      if (len > FILE_MAX_CHARS) {
        return JSON.stringify({ ok: false, error: `文件内容过大（${len} 字符 > ${FILE_MAX_CHARS}），请缩小后再生成` });
      }
      return JSON.stringify(obj);
    }
    let s = typeof obj === "string" ? obj : JSON.stringify(obj);
    if (s.length > RESULT_CAP) s = s.slice(0, RESULT_CAP) + "\n…(结果已截断)";
    return s;
  }
  // 工具结果 → API 消息 content：截图对象转多模态数组（大图 base64 内联，当轮可见）；
  // 配置了视觉模型（__visionText 已解读）时只传解读文本——主模型无视觉，不内联图片
  function toolResultForApi(obj) {
    if (obj && obj.__screenshot) {
      if (obj.__visionText != null) {
        return [
          {
            type: "text",
            text: `[页面截图 ${obj.width}×${obj.height}（${obj.area}），已由视觉模型解读]\n${obj.__visionText}`,
          },
        ];
      }
      if (obj.dataUrl) {
        return [
          {
            type: "text",
            text: `[页面截图 ${obj.width}×${obj.height}（${obj.area}），大图已内联当轮可见；缩略图已存对话历史，页面变化后建议重新截图]`,
          },
          { type: "image_url", image_url: { url: obj.dataUrl } },
        ];
      }
    }
    if (obj && obj.__file) {
      // 文件对象：API 只给摘要（内容不进模型上下文，省 token；用户从对话下载按钮取文件）
      return `[已生成文件 ${obj.filename}（${formatFileSize(String(obj.content || "").length)}），可在对话中点击下载]`;
    }
    return toolResultString(obj);
  }
  // 人类可读文件大小
  function formatFileSize(n) {
    n = Number(n) || 0;
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
    if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
    return n + " B";
  }
  // 工具执行统一超时保护：异步工具（fetch/自定义实现/run_js 异步结果）挂起或网络黑洞时，
  // 60s 后以「工具超时」错误返回（照常进入 agent 上下文，由 LLM 决策重试或换方案），
  // 避免工具永不返回导致 agent 循环永久卡死。同步死循环（run_js 内 while(true)）无法中断——主线程阻塞无抢占。
  // signal 可选：abort 时立即以 AbortError 拒绝（用户点停止后工具执行立即中断，不必等工具自然结束）
  const TOOL_TIMEOUT_MS = 60000;
  function withToolTimeout(promise, name, signal) {
    return Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        if (signal) {
          if (signal.aborted) return reject(new DOMException("Aborted", "AbortError"));
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true }
          );
        }
        setTimeout(() => reject(new Error(`工具 ${name} 执行超时(${TOOL_TIMEOUT_MS / 1000}s)`)), TOOL_TIMEOUT_MS);
      }),
    ]);
  }
  // var_save/var_load/var_clear：长程任务状态存档（见 SYSTEM_PROMPT「长程任务状态保存」段）。常驻内置
  const VAR_STORE_DEFS = [
    {
      type: "function",
      function: {
        name: "var_save",
        description:
          "保存一个长程任务的状态变量（按当前对话隔离持久化，刷新/中断后可用 var_load 恢复）。用于长程任务（递归抓取、批量处理、多页操作等）在批次边界保存进度：已处理列表、待处理队列、抽取规则、token 等。值必须是 JSON 可序列化数据，禁止存 DOM 元素/引用（刷新后失效）。同名单覆盖更新。每对话预算 1M 字符，超限自动删除最旧存档并在返回的 evicted 字段列出；单变量上限 256K 字符。",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "变量名（字母或下划线开头，仅字母数字下划线）" },
            value: { description: "要保存的值（JSON 可序列化：数组/对象/字符串/数字/布尔）" },
          },
          required: ["name", "value"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "var_load",
        description:
          "读取当前对话保存的状态变量。省略 name 返回全部（keys + values），用于任务开始时检查是否有存档。已过期的自动清除。",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "变量名（省略则返回全部）" },
          },
          required: [],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "var_clear",
        description:
          "清理当前对话保存的状态变量。省略 name 清空全部；任务全部完成后调用清理存档。",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "变量名（省略则清空全部）" },
          },
          required: [],
        },
      },
    },
  ];
  // global_store：跨域名全局键值存储（GM，所有站点共享、无 TTL）。与 var_save（同域、按对话、7 天有效）
  // 和 memorize（文本记忆、注入上下文）互补——存 agent 跨页面/跨站点共享的结构化数据
  const GLOBAL_STORE_DEF = {
    type: "function",
    function: {
      name: "global_store",
      description:
        "跨域名全局键值存储（GM，所有站点共享、无过期）：保存/读取 agent 跨页面共享的结构化数据（项目配置、用户偏好、页面 A 提取需在页面 B 使用的数据等）。action: get 读取单键 / set 写入（覆盖同名键，值 JSON 可序列化）/ delete 删除 / list 列出全部键与摘要。与 var_save（仅同域名、按对话、7 天有效）和 memorize（文本记忆，注入上下文）互补。set/delete 为全局写操作：用户明确要求保存/删除时可直接 confirmed:true 调用；否则先向用户说明将写入的内容并确认。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["get", "set", "delete", "list"], description: "操作类型" },
          key: { type: "string", description: "键名（get/set/delete 必填，字母或下划线开头，仅字母数字下划线）" },
          value: { type: "string", description: "set 时的值：JSON 字符串（工具自动解析为对象/数组/数字，解析失败按原字符串保存），或直接传字符串/数字/布尔" },
          confirmed: { type: "boolean", description: "set/delete 用户确认为 true" },
        },
        required: ["action"],
      },
    },
  };
  // cross_page：跨页面通信（GM 信箱，跨域名所有页面实例共享）。B 页面发 → A 页面下次请求自动注入收到
  const CROSS_PAGE_DEF = {
    type: "function",
    function: {
      name: "cross_page",
      description:
        "跨页面通信（GM 信箱，跨域名所有页面实例共享）：给其他页面的 agent 发消息 / 查看收件。action: send 发送（to 为目标域名如 mypikpak.com 或 * 广播；payload 为消息文本；接收方 agent 会在其下次请求时自动收到并注入上下文，也可调 inbox 主动查看）/ inbox 查看当前域未读消息 / mark_read 标记已读（处理完某条后调用，避免重复提示）/ clear 清空当前域已读消息 / peers 列出当前在线页面域（发消息前可先查目标是否在线）。发送到未打开的域会滞留信箱，对方打开后收到（异步投递，7 天有效）。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["send", "inbox", "mark_read", "clear", "peers"], description: "操作类型" },
          to: { type: "string", description: "send 时的目标：目标域名（如 mypikpak.com）或 *（广播给所有页面）" },
          payload: { type: "string", description: "send 时的消息内容" },
          id: { type: "string", description: "mark_read 时的消息 id（inbox 返回）" },
        },
        required: ["action"],
      },
    },
  };
  // create_file：生成文本文件并在对话中提供下载（只读生成，无需确认）
  const CREATE_FILE_DEF = {
    type: "function",
    function: {
      name: "create_file",
      description:
        "生成一个文本文件（.txt / .md / .json / .csv / .js / .html 等）并在对话中显示下载按钮，用户点击即可保存到本地。生成的文件卡片带「预览」：.md 渲染为 markdown、.json 自动缩进、代码/文本等宽展示、.html 可打开渲染预览——用户可先预览再决定是否下载。HTML 还提供「页面内预览」：全屏覆盖当前页面、可执行脚本、自带 ✕ / Esc / 面板按钮关闭，可随时从卡片再次打开。生成 .html 时遵循「简洁、美观、大方」：内容自适应宽度（小屏也不溢出）、配色克制、留白充足，不堆砌装饰；如需在内容里提供「关闭预览」按钮，用 window.__waClosePreview()（预览自带关闭入口，非必须）。除非用户明确要求自动下载，不要触发下载：卡片自带的下载/预览按钮由用户按需使用即可。content 为完整文件内容；filename 需含扩展名。文件内容保留在对话历史（刷新后仍可下载），单文件上限 500K 字符。适合把答案、清单、代码、整理后的数据输出成文件交给用户。",
      parameters: {
        type: "object",
        properties: {
          filename: { type: "string", description: "文件名（含扩展名，如 report.md / data.json / notes.txt）" },
          content: { type: "string", description: "文件完整内容" },
        },
        required: ["filename", "content"],
      },
    },
  };
  // verify_html：交付 HTML 前验证能否正常渲染（静态解析 + iframe 渲染错误捕获 + 可选视觉确认）。
  // 复用 createHtmlFrame 渲染组件（sandbox 隔离 / same-origin 视觉两模式）
  const VERIFY_HTML_DEF = {
    type: "function",
    function: {
      name: "verify_html",
      description:
        "验证一段 HTML 能否正常渲染，Agent 生成 HTML 后应先验证再交付。三层：1) 静态结构解析（标签配对/嵌套错误、空白 body 警告、外部资源提示）；2) iframe 真实渲染，捕获 JS 运行时错误、未捕获 Promise 拒绝、资源(图片/脚本/样式)加载失败——判断「能否打开」的核心；3) visual:true 时截渲染图让视觉模型确认视觉效果（渲染在独立离屏 iframe 进行，与用户预览互不影响；用户预览用生成文件卡片的「预览」按钮）。返回 {ok, errors:[{type,severity,message,source?}]}，errors 含 error 级应修复后重新验证再交付。",
      parameters: {
        type: "object",
        properties: {
          html: { type: "string", description: "要验证的完整 HTML 内容" },
          visual: { type: "boolean", description: "是否做视觉确认（截图给视觉模型看），默认 false" },
          width: { type: "integer", description: "visual 预览框宽度 px，默认 460" },
          height: { type: "integer", description: "visual 预览框高度 px，默认 560" },
        },
        required: ["html"],
      },
    },
  };
  // verify_js：交付 JS 代码前验证语法与可运行性（new Function 语法校验 + sandbox iframe 试运行捕获运行时错误）
  const VERIFY_JS_DEF = {
    type: "function",
    function: {
      name: "verify_js",
      description:
        "验证一段 JS 代码能否正常加载运行，Agent 生成 JS 文件后应先验证再交付。两层：1) new Function 语法校验（捕获语法错误，含 ES Module 的 import/export——浏览器普通 script 不可用会报语法错）；2) 在 sandbox iframe 中试运行（隔离执行，不碰父页面），捕获运行时异常、未捕获 Promise 拒绝、脚本运行中输出的 console.error（如 try/catch + console.error 的错误处理）、资源加载失败——判断「能否运行」的核心。返回 {ok, errors:[{type,severity,message,source?}]}，errors 含 error 级应修复后重新验证再交付。注意：验证约需数秒（等待异步代码稳定）；纯函数定义无顶层执行时不测函数体内部错误（需在真实调用场景验证）；依赖 Node 环境（require/process）或浏览器 API 的代码在沙箱中会因环境差异报错，属预期结果。",
      parameters: {
        type: "object",
        properties: {
          code: { type: "string", description: "要验证的 JS 源码" },
        },
        required: ["code"],
      },
    },
  };
  // ---------- 可插拔本地 Server（server 工具：抓取/批量/文件读写） ----------
  // 设置中配置「Server 地址」后启动探测 /api/health；ready 时注入 server 工具（buildTools + findToolImpl），
  // 未配置/未 ready 则完全无感（可插拔）。server 为单一 Node 文件（tampermonkey.web-assist.server.js，零依赖），
  // ---- D3.5 server 扩展工具：fetch/fs/对话检索/自动落盘/心跳 ----
  // 能力：fetch（绕过 CORS）/ fetch_batch（并发批量）/ fs（白名单目录读写）。
  let serverStatus = null; // { connected, url, generation, version, capabilities, root, tools }
  let serverConnectionGeneration = 0;
  // 「Server 地址」= API 根地址（含服务前缀，如 http://127.0.0.1:8787/remote/assist）；
  // 具体端点统一挂其下的 /api 前缀（与 server 端 API_MOUNT = BASE_PATH + "/api" 一致）
  const SERVER_API_PATH = "/api";
  const SERVER_HTTP_TIMEOUT = 8000; // server 是本地服务：8s 足够，避免半挂 server 让工具干等 30s
  const SERVER_HEARTBEAT_MS = 60000; // 心跳周期：周期重探 health，断联自动拔出 / 恢复自动重连补同步
  const SERVER_FAIL_THRESHOLD = 3; // 连续失败次数达此值判定断开（拔出工具 + 一次性提示）
  const normalizeServerUrl = (value) => String(value || "").trim().replace(/\/+$/, "");
  const serverApiUrl = (baseUrl, endpoint) => normalizeServerUrl(baseUrl) + SERVER_API_PATH + endpoint;
  function captureServerConnection() {
    const status = serverStatus;
    const url = normalizeServerUrl(chatSettings.serverUrl);
    if (!url || !status || !status.connected || normalizeServerUrl(status.url) !== url) return null;
    const generation = status.generation;
    return {
      url,
      status,
      isCurrent: () => !!(
        serverStatus &&
        serverStatus.connected &&
        serverStatus.generation === generation &&
        normalizeServerUrl(serverStatus.url) === url &&
        normalizeServerUrl(chatSettings.serverUrl) === url
      ),
    };
  }
  // server 工具定义不再写死：由 server 端经 /tools 动态声明（toolDefs 探测定时拉取），
  // TTS：经本地 server 代理 edge-tts 合成 MP3 并播放（server 需声明 tts 能力；UI 选中朗读与 agent tts 工具共用）
  async function ttsToSpeech(text, voice) {
    const url = normalizeServerUrl(chatSettings.serverUrl);
    if (!url) throw new Error("未配置 Server 地址（设置 → 服务与备份 → 本地服务）");
    const connection = captureServerConnection();
    if (!connection) throw new Error("Server 未连接，请确认已启动 node tampermonkey.web-assist.server.js");
    if (!connection.status.capabilities.includes("tts")) throw new Error("Server 未提供 tts 能力（请更新 server）");
    const res = await gmFetch(serverApiUrl(connection.url, "/tts/edge"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, voice }),
      responseType: "arraybuffer",
      retries: 1,
      timeout: 15000,
    });
    if (!connection.isCurrent()) throw new Error("Server 连接已切换，请重试");
    if (!res || !res.ok) throw new Error(`tts 请求失败（HTTP ${res ? res.status : "?"}）`);
    const buf = await res.arrayBuffer();
    if (!connection.isCurrent()) throw new Error("Server 连接已切换，请重试");
    if (!buf || !buf.byteLength) throw new Error("tts 未返回音频");
    // server 错误时返回 JSON {ok:false,error}（200）；MP3 二进制 TextDecoder 乱码 → JSON.parse 抛 SyntaxError，当音频
    let err = null;
    try {
      err = JSON.parse(new TextDecoder().decode(buf));
    } catch (e) {}
    if (err && err.ok === false) throw new Error(err.error || "tts 失败");
    const blob = new Blob([buf], { type: "audio/mpeg" });
    const audioUrl = URL.createObjectURL(blob);
    const audio = new Audio(audioUrl);
    await audio.play();
    audio.onended = () => URL.revokeObjectURL(audioUrl);
    return true;
  }
  // server 加能力无需改客户端（与 MCP tools/list 对齐）。serverToolImpls 负责按名分发实现
  const serverToolImpls = {
    async server_info() {
      const url = normalizeServerUrl(chatSettings.serverUrl);
      if (!url) return { ok: false, error: "未配置 server 地址（设置 → Server 地址）" };
      const connection = captureServerConnection();
      if (!connection) {
        return { ok: false, error: `server 未连接（${url}）：请确认已启动 node tampermonkey.web-assist.server.js 且地址正确` };
      }
      const status = connection.status;
      return {
        ok: true,
        url: status.url,
        version: status.version,
        capabilities: status.capabilities,
        root: status.root,
        message: `已连接 ${status.url}（能力：${status.capabilities.join(" / ")}，root: ${status.root}）`,
      };
    },
    async tts(args = {}) {
      const text = String(args.text || "").trim();
      if (!text) return { ok: false, error: "缺少 text（要朗读的文本）" };
      try {
        await ttsToSpeech(text, String(args.voice || "").trim());
        return { ok: true, message: "已播放语音（edge-tts）" };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    },
    async server_fetch(args = {}) {
      const url = String(args.url || "").trim();
      if (!url) return { ok: false, error: "缺少 url" };
      return serverApiCall("/fetch", { url, max_bytes: parseInt(args.max_bytes, 10) || undefined });
    },
    async server_fetch_batch(args = {}) {
      const urls = Array.isArray(args.urls) ? args.urls.map((u) => String(u)).filter(Boolean) : [];
      if (!urls.length) return { ok: false, error: "缺少 urls 数组" };
      return serverApiCall("/fetch-batch", { urls, max_bytes: parseInt(args.max_bytes, 10) || undefined });
    },
    async server_fs_read(args = {}) {
      const p = String(args.path || "").trim();
      if (!p) return { ok: false, error: "缺少 path（相对 server root 的文件路径）" };
      return serverApiCall("/fs/read", { path: p });
    },
    async server_fs_write(args = {}) {
      const p = String(args.path || "").trim();
      const content = String(args.content ?? "");
      if (!p) return { ok: false, error: "缺少 path（相对 server root 的文件路径）" };
      if (args.confirmed !== true) {
        return needConfirm(`确认写入本地文件（server root 内）？\n路径：${p}\n内容预览：${truncateText(content, 200)}`);
      }
      return serverApiCall("/fs/write", { path: p, content });
    },
    // 检索已落盘对话：按关键词匹配会话 name/title/id 与消息内容，返回命中会话+片段上下文
    //（对话随每轮保存自动落盘到 server，无需手动备份）
    async conversation_search(args = {}) {
      const query = String(args.query || "").trim();
      if (!query) return { ok: false, error: "缺少 query（要搜索的关键词）" };
      return serverApiCall("/conversations/search", {
        query,
        origin: String(args.origin || "").trim() || location.origin,
        limit: parseInt(args.limit, 10) || undefined,
      });
    },
    // 取完整对话（恢复上下文）：convId 由 conversation_search 返回；ts 可选指定快照
    async conversation_get(args = {}) {
      const convId = String(args.convId || "").trim();
      if (!convId) return { ok: false, error: "缺少 convId（conversation_search 返回的会话 id）" };
      return serverApiCall("/conversations/get", {
        convId,
        origin: String(args.origin || "").trim() || location.origin,
        ts: String(args.ts || "").trim() || undefined,
      });
    },
  };
  // 连续失败计数：任何 server 交互（工具调用 / 落盘 / 心跳）失败都计一次，达阈值判定断开。
  // 成功一次即重置——server 恢复后第一次成功自动重连，无需手动刷新。
  let serverFailCount = 0;
  let serverProbeGeneration = 0;
  function registerServerFailure() {
    if (!serverStatus || !serverStatus.connected) return; // 已断开：不再累计（长时间 down 期间心跳每 60s 失败一次，避免计数无限增长）
    serverFailCount += 1;
    if (serverFailCount >= SERVER_FAIL_THRESHOLD) {
      disconnectServer("server 连续请求失败，已断开连接（对话落盘暂停，本地对话仍保留，恢复后自动续传）");
    }
  }
  // 断开：置空连接状态 → 工具从 buildTools/findToolImpl 拔出 → 刷新状态行 + 一次性提示（仅真正断开时）
  function disconnectServer(msg) {
    if (!serverStatus || !serverStatus.connected) return; // 已是断开态：不重复提示
    serverStatus = null;
    serverFailCount = 0;
    refreshServerStatusLine();
    console.warn(`[web-assist] ${msg}`);
    notify(`🔌 ${msg}`, "error");
  }
  // server API 调用（统一错误处理：未配置/未连接/请求失败 + 失败计数自动断开）
  async function serverApiCall(endpoint, body) {
    const url = normalizeServerUrl(chatSettings.serverUrl);
    if (!url) return { ok: false, error: "未配置 server 地址（设置 → Server 地址）" };
    const connection = captureServerConnection();
    if (!connection) return { ok: false, error: `server 未连接（${url}）：请确认 server 已启动` };
    try {
      const res = await gmFetch(serverApiUrl(connection.url, endpoint), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        retries: 1,
        timeout: SERVER_HTTP_TIMEOUT, // 本地服务短超时：半挂 server 8s 内返回错误而非干等 30s
        signal: ctxSignal(), // 停止时立即中断（调用时刻同步快照）
      });
      if (!connection.isCurrent()) return { ok: false, error: "server 连接已切换，请重试" };
      if (!res.ok) {
        registerServerFailure(); // HTTP 非 2xx（路由 404 / 5xx）：server 异常
        return { ok: false, error: `server HTTP ${res.status}` };
      }
      const data = await res.json();
      if (!connection.isCurrent()) return { ok: false, error: "server 连接已切换，请重试" };
      serverFailCount = 0; // 成功：重置失败计数（含业务错误 {ok:false} —— 能响应即 server 存活）
      return data && typeof data === "object" ? data : { ok: false, error: "server 返回异常" };
    } catch (e) {
      if (connection.isCurrent()) registerServerFailure(); // 网络失败 / 超时：当前 server 断联或半挂
      return { ok: false, error: `server 请求失败: ${e.message}（请确认 server 已启动）` };
    }
  }
  // 探测 server：health 成功后拉 /tools 动态获取工具定义（server 自我声明，加能力无需改客户端）。
  // 同时作为心跳（SERVER_HEARTBEAT_MS 周期）：
  //   · 持续在线 → 静默刷新（不打扰、不重复提示）
  //   · 断开 → 恢复（此前 null）→ 提示 + 立即补同步（该 URL 的旧基线会补齐断联期间的会话变化）
  //   · 失败 → registerServerFailure 计数，达阈值自动断开（拔工具 + 提示）
  async function probeServerHealth() {
    const generation = ++serverProbeGeneration;
    const url = normalizeServerUrl(chatSettings.serverUrl);
    const isCurrentProbe = () => generation === serverProbeGeneration && normalizeServerUrl(chatSettings.serverUrl) === url;
    if (!url) return;
    try {
      const res = await gmFetch(serverApiUrl(url, "/health"), {
        method: "GET",
        timeout: SERVER_HTTP_TIMEOUT,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const h = await res.json();
      if (!h || h.ok !== true) throw new Error("health 返回异常");
      if (!isCurrentProbe()) return;
      let tools = [];
      try {
        const tres = await gmFetch(serverApiUrl(url, "/tools"), {
          method: "GET",
          timeout: SERVER_HTTP_TIMEOUT,
        });
        if (tres.ok) {
          const td = await tres.json();
          if (td && Array.isArray(td.tools)) tools = td.tools;
        }
      } catch (e) {
        tools = []; // /tools 失败不阻断连接（兼容旧版 server 无此端点）
      }
      if (!isCurrentProbe()) return;
      const previousStatus = serverStatus;
      const continuedConnection = !!(
        previousStatus &&
        previousStatus.connected &&
        normalizeServerUrl(previousStatus.url) === url
      );
      if (continuedConnection && Number.isFinite(previousStatus.generation)) {
        serverConnectionGeneration = Math.max(serverConnectionGeneration, previousStatus.generation);
      }
      serverStatus = {
        connected: true,
        url,
        generation: continuedConnection ? previousStatus.generation : ++serverConnectionGeneration,
        version: h.version,
        capabilities: h.capabilities || [],
        root: h.root,
        tools,
      };
      serverFailCount = 0; // 成功：重置失败计数
      refreshServerStatusLine();
      if (!continuedConnection) {
        // 仅「断开→重连」时提示 + 补同步（首次连接也走这里）；持续在线的心跳静默
        console.log(`[web-assist] server 已连接（${serverStatus.url}，能力：${serverStatus.capabilities.join(", ")}，工具：${tools.length} 个）`);
        notify(`🔌 server 已连接（${(h.capabilities || []).join(" / ")} · ${tools.length} 个工具）`, "success");
        // 重连/首次连接：把当前已有对话全量落盘一份（之后每次保存自动同步）
        setTimeout(() => syncConversationsToServer(), 300);
      }
    } catch (e) {
      if (!isCurrentProbe()) return;
      registerServerFailure(); // 心跳失败计一次（达阈值自动断开）；boot 时 serverStatus 本为 null，disconnectServer 内部短路不重复提示
      console.warn(`[web-assist] server 不可达（${url}）: ${e.message}`);
    }
  }
  // 对话自动落盘：saveConversations 每次保存后调用，server 已连接时把「有变化的会话」推给 server，
  // 按会话独立写 conversations/<域名>/<会话标题>/<时间戳>.json（本地磁盘 + localStorage 双备份，
  // 页面数据丢失后可用 conversation_search/get 找回）。独立 2s debounce 合并短时间多次保存。
  // 每个规范化 Server URL 各自维护成功同步基线，只带 updatedAt 晚于该 URL 基线的会话；
  // 流式守卫：流式期间每个 delta 都触发 saveConversations，若照常落盘会在一次长回复里写出
  // 十几份内容几乎相同的快照——流式中跳过，debounce 被持续 re-arm，
  // 直到一轮完整结束（streaming 置 false 后 2s）才真正写一份稳定快照，恰好对应「每轮追加」
  const lastServerSyncAtByUrl = new Map();
  const syncConversationsToServer = debounce(() => {
    const connection = captureServerConnection();
    if (!connection) return;
    const { url } = connection;
    for (const st of convStates.values()) if (st.streaming) return; // 有会话在流式：跳过，等轮次稳定
    if (isInlineAgentStreaming()) return; // inline 对话流式同理
    // 收集自上次同步以来有变化的会话（updatedAt 是每轮/每次保存都刷新的时间戳）
    const hasServerSyncBaseline = lastServerSyncAtByUrl.has(url);
    const lastServerSyncAt = lastServerSyncAtByUrl.get(url) || 0;
    const changed = {};
    for (const [id, c] of Object.entries(convData.conversations || {})) {
      if (!hasServerSyncBaseline || (c.updatedAt || 0) > lastServerSyncAt) changed[id] = c;
    }
    if (!Object.keys(changed).length) return; // 无变化会话：跳过（避免无谓重写）
    const sentAt = Date.now(); // 发送时刻先推进基线，防同步期间的并发改动被吞
    try {
      gmFetch(serverApiUrl(url, "/conversations/dump"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ origin: location.origin, conversations: changed }),
        retries: 1,
        timeout: SERVER_HTTP_TIMEOUT,
      })
        .then((r) => {
          if (!connection.isCurrent()) return;
          if (r && r.ok) lastServerSyncAtByUrl.set(url, Math.max(lastServerSyncAtByUrl.get(url) || 0, sentAt));
          else if (r) registerServerFailure(); // HTTP 非 2xx：server 异常
        })
        .catch(() => {
          if (connection.isCurrent()) registerServerFailure();
        }); // 网络失败/超时：当前 server 断联（达阈值自动断开；对话仍在本机 localStorage，不阻塞保存流程）
    } catch (e) {}
  }, 2000);
  // 手动全量备份/恢复到本地 Server（复用 Drive 的全量 payload：全局设置 + 所有站点 site 配置 +
  // 当前站会话/标注/任务状态；落盘 server 本地磁盘，无 Drive 配额/大小限制）
  async function backupToServer() {
    const url = normalizeServerUrl(chatSettings.serverUrl);
    if (!url) throw new Error("未配置 Server 地址（设置 → 服务与备份 → 本地服务）");
    const connection = captureServerConnection();
    if (!connection) throw new Error("Server 未连接，请确认已启动 node tampermonkey.web-assist.server.js");
    const payload = buildDriveBackupPayload();
    const res = await gmFetch(serverApiUrl(connection.url, "/state/dump"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ origin: location.origin, payload }),
      retries: 1,
      timeout: SERVER_HTTP_TIMEOUT,
    });
    if (!connection.isCurrent()) throw new Error("Server 连接已切换，请重试");
    const j = res && res.ok ? await res.json() : { ok: false, error: `HTTP ${res ? res.status : "?"}` };
    if (!connection.isCurrent()) throw new Error("Server 连接已切换，请重试");
    if (!j || !j.ok) throw new Error((j && j.error) || "备份失败");
    return j;
  }
  async function fetchServerBackup() {
    const url = normalizeServerUrl(chatSettings.serverUrl);
    if (!url) throw new Error("未配置 Server 地址（设置 → 服务与备份 → 本地服务）");
    const connection = captureServerConnection();
    if (!connection) throw new Error("Server 未连接，请确认已启动 node tampermonkey.web-assist.server.js");
    const res = await gmFetch(serverApiUrl(connection.url, "/state/load"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ origin: location.origin }),
      retries: 1,
      timeout: SERVER_HTTP_TIMEOUT,
    });
    if (!connection.isCurrent()) throw new Error("Server 连接已切换，请重试");
    const j = res && res.ok ? await res.json() : { ok: false, error: `HTTP ${res ? res.status : "?"}` };
    if (!connection.isCurrent()) throw new Error("Server 连接已切换，请重试");
    if (!j || !j.ok) throw new Error((j && j.error) || "获取备份失败");
    if (j.found === false) throw new Error(j.message || "该站点还没有 Server 备份（请先「备份到 Server」）");
    return { ok: true, payload: j.payload, meta: { ts: j.ts, bytes: j.bytes, fromOrigin: j.fromOrigin } };
  }
  // 设置面板连接状态行刷新（面板已挂载时）
  function refreshServerStatusLine() {
    const el = document.getElementById("pc-server-status");
    if (!el) return;
    if (serverStatus && serverStatus.connected) {
      el.className = "pc-service-status-icon pc-ok";
      el.title = `已连接（${serverStatus.capabilities.join(" / ")}）· root: ${serverStatus.root}`;
    } else {
      const url = String(chatSettings.serverUrl || "").trim();
      el.className = "pc-service-status-icon" + (url ? " pc-err" : "");
      el.title = url ? "未连接（请确认 server 已启动、地址正确）" : "未配置（留空禁用 server 工具）";
    }
    // 备份/恢复按钮随连接态可用（未连接时点击只会报错，禁用更清晰）
    const connected = !!(serverStatus && serverStatus.connected);
    const bb = document.getElementById("pc-server-backup");
    const rb = document.getElementById("pc-server-restore");
    if (bb) bb.disabled = !connected;
    if (rb) rb.disabled = !connected;
    refreshSelBarTtsBtn(); // server 能力变化：同步选区浮条朗读按钮显隐
    refreshSettingsOverview();
  }
  // 动态组装工具集：内置 + DOM 编辑组(开关) + save_skill + manage_skills + run_js(开关) + 自定义工具
  // ---- D3.6 工具集组装 / findToolImpl / memorize ----
  function buildTools() {
    const defs = [...TOOL_DEFS_BASE, TAKE_SCREENSHOT_DEF, CREATE_FILE_DEF, VERIFY_HTML_DEF, VERIFY_JS_DEF, SAVE_SKILL_DEF, MANAGE_SKILLS_DEF, MEMORIZE_DEF, MANAGE_MEMORY_DEF, GLOBAL_STORE_DEF, CROSS_PAGE_DEF, ...VAR_STORE_DEFS];
    if (chatSettings.domToolsEnabled !== false) defs.push(...DOM_EDIT_DEFS); // DOM 编辑组默认开启
    if (chatSettings.runJsEnabled) defs.push(RUN_JS_DEF);
    if (serverStatus && serverStatus.connected && serverStatus.tools && serverStatus.tools.length) {
      defs.push(...serverStatus.tools); // server 已连接：注入其自我声明的工具（动态，可插拔）
    }
    for (const ct of customTools) defs.push(ct.def);
    return defs;
  }
  function findToolImpl(name) {
    // run_js 禁用开关：关闭时彻底不可调用（防 prompt 注入诱导模型显式调用 run_js 绕过 tools 可见性限制）
    if (name === "run_js" && !chatSettings.runJsEnabled) return null;
    if (TOOL_IMPL[name]) return TOOL_IMPL[name];
    // server 工具：仅连接时可用（纵深防御：buildTools 不注入 def 时模型不可见，此处防 UI run_tool 等显式调用）
    if (serverStatus && serverStatus.connected && serverToolImpls[name]) return serverToolImpls[name];
    const ct = customTools.find((t) => t.name === name);
    if (ct) return (args) => runCustomTool(ct, args);
    return null;
  }

  // memorize：长期记忆写入（跨会话持久化，以 <MEMORY> 块随对话注入）。写操作：需用户确认
  const MEMORIZE_DEF = {
    type: "function",
    function: {
      name: "memorize",
      description:
        "把内容记入长期记忆（跨会话持久化，新会话也生效，以 <MEMORY> 块随每次对话注入）。用于记录用户明确要求记住的偏好/事实，以及完成有价值操作流程后的反思总结（错误尝试与成功路径）。scope: global 全局（默认，跨域名，如用户偏好）/ site 仅当前站点（如本站特有操作流程）。追加时按行去重。写操作：先向用户说明将记录的内容，用户确认后以 confirmed:true 调用。",
      parameters: {
        type: "object",
        properties: {
          content: { type: "string", description: "要记住的内容（多行列表，写清错误尝试与成功路径）" },
          scope: { type: "string", enum: ["global", "site"], description: "作用域，缺省 global" },
          confirmed: { type: "boolean", description: "用户已确认为 true" },
        },
        required: ["content"],
      },
    },
  };
  // manage_memory：查看/删除长期记忆（记忆全文已在 <MEMORY> 中可见，list 用于精确获取；delete 按关键字删行）
  const MANAGE_MEMORY_DEF = {
    type: "function",
    function: {
      name: "manage_memory",
      description:
        "管理长期记忆：list 返回指定作用域记忆全文；delete 删除包含指定关键字的条目（行级匹配，按行删除）。scope 缺省 global；delete 为写操作，需用户确认后以 confirmed:true 调用。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "delete"], description: "操作类型" },
          contains: { type: "string", description: "delete 时的匹配关键字（删除包含它的条目行）" },
          scope: { type: "string", enum: ["global", "site"], description: "作用域，缺省 global" },
          confirmed: { type: "boolean", description: "delete 用户确认为 true" },
        },
        required: ["action"],
      },
    },
  };

  // ---------- D4. 截图引擎（take_screenshot 的渲染层） ----------
  // html2canvas 动态加载：GM_xmlhttpRequest 绕过页面 CSP 抓 CDN 源码，在隔离 world 执行
  // （DOM/CSSOM 与页面共享，canvas 绘制不受隔离影响）；三级 CDN 依次尝试，成功缓存。
  const SCREENSHOT_CDNS = [
    "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js",
    "https://unpkg.com/html2canvas@1.4.1/dist/html2canvas.min.js",
    "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js",
  ];
  let html2canvasLoader = null;
  // 在任意可见作用域找已挂载的 html2canvas（沙箱 new Function 的全局对象可能是页面 world，挂到 unsafeWindow 上）
  function findHtml2canvas() {
    if (window.html2canvas) return window.html2canvas;
    if (typeof unsafeWindow !== "undefined" && unsafeWindow && unsafeWindow.html2canvas) return unsafeWindow.html2canvas;
    return null;
  }
  function loadHtml2canvas() {
    if (html2canvasLoader) return html2canvasLoader;
    html2canvasLoader = (async () => {
      const existing = findHtml2canvas();
      if (existing) return existing;
      let lastErr = null;
      for (const url of SCREENSHOT_CDNS) {
        try {
          const res = await gmFetch(url, { headers: { accept: "application/javascript" } });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const src = await res.text();
          if (!src || src.length < 1000) throw new Error(`CDN 返回内容异常（${(src || "").length} 字节）`);
          // ① 沙箱 world 执行（UMD 挂载点可能是沙箱 window 或页面 window——两种情况都查）
          let execErr = null;
          try {
            new Function(src)();
          } catch (e) {
            execErr = e;
          }
          let got = findHtml2canvas();
          if (got) return got;
          // ② 沙箱执行失败（如被拦截）：页面 world eval 兜底（受页面 CSP unsafe-eval 限制时也会失败）
          if (execErr && typeof unsafeWindow !== "undefined" && unsafeWindow && typeof unsafeWindow.eval === "function") {
            try {
              unsafeWindow.eval(src);
            } catch (e) {
              execErr = new Error(`页面 world 执行也被拒绝（${e && e.message ? e.message : "CSP 或沙箱限制"}）`);
            }
            got = findHtml2canvas();
            if (got) return got;
          }
          lastErr = execErr || new Error("执行完成但未找到 html2canvas 全局（沙箱与页面 world 均未挂载）");
        } catch (e) {
          lastErr = e;
        }
      }
      throw new Error(
        `html2canvas 加载失败（${SCREENSHOT_CDNS.length} 个 CDN 均失败：${lastErr ? lastErr.message : "未知错误"}）——截图需访问外部 CDN，请检查网络`
      );
    })();
    // 失败不缓存：允许下次截图重试（网络恢复 / 换环境后自动恢复）
    html2canvasLoader.catch(() => {
      html2canvasLoader = null;
    });
    return html2canvasLoader;
  }
  // 截图安全上限：html2canvas 对极高 DOM 内存/耗时不可控，超限提示改用视口/元素
  const SCREENSHOT_MAX_HEIGHT = 20000;
  // 渲染截图：area=viewport 渲染视口区域 / fullpage 渲染整页 / element 渲染指定元素。返回 {ok, canvas} 或 {ok:false, error}
  async function renderScreenshot(area, idx) {
    const h2c = await loadHtml2canvas();
    const docEl = document.documentElement;
    const body = document.body;
    const contentW = Math.max(docEl.scrollWidth, body ? body.scrollWidth : 0, window.innerWidth);
    const contentH = Math.max(docEl.scrollHeight, docEl.offsetHeight, body ? body.scrollHeight : 0, window.innerHeight);
    let target = docEl;
    const opts = {};
    if (area === "viewport") {
      opts.x = window.scrollX;
      opts.y = window.scrollY;
      opts.width = window.innerWidth;
      opts.height = window.innerHeight;
      opts.windowWidth = window.innerWidth;
      opts.windowHeight = window.innerHeight;
    } else if (area === "fullpage") {
      if (contentH > SCREENSHOT_MAX_HEIGHT) {
        return {
          ok: false,
          error: `页面总高 ${contentH}px 超过截图安全上限（${SCREENSHOT_MAX_HEIGHT}px），请改用 area=viewport 截当前视口，或 area=element 截指定元素`,
        };
      }
      opts.windowWidth = contentW;
      opts.windowHeight = contentH;
    } else {
      // element：按快照编号定位（失效与快照同机制）
      const el = elByIdx(idx);
      if (!el || !document.contains(el)) return { ok: false, error: aliveError().error || "元素不存在" };
      target = el;
      const h = el.getBoundingClientRect().height;
      if (h > SCREENSHOT_MAX_HEIGHT) {
        return { ok: false, error: `元素高度 ${Math.round(h)}px 超过截图安全上限，请改用 area=viewport` };
      }
    }
    try {
      const canvas = await h2c(target, {
        useCORS: true, // 尽力 CORS 加载跨域图
        allowTaint: false, // 不污染画布，保证 toDataURL 可导出
        scale: Math.min(window.devicePixelRatio || 1, 1.5),
        imageTimeout: 8000,
        backgroundColor: "#ffffff",
        ...opts,
        onclone: (doc) => {
          // 跨域图片补 crossOrigin（有 CORS 头的可绘制；无 CORS 头会渲染失败，走 catch 降级提示）
          for (const img of doc.querySelectorAll("img")) {
            if (img.src && !/^(data:|blob:)/.test(img.src)) img.crossOrigin = "anonymous";
          }
          // 隐藏脚本自身 UI（不把助手面板截进图）
          const root = doc.getElementById("webassist-root");
          if (root) root.style.display = "none";
        },
      });
      return { ok: true, canvas };
    } catch (e) {
      return {
        ok: false,
        error: `截图渲染失败: ${e.message}（若页面含无 CORS 头的跨域图片，html2canvas 无法绘制；可尝试对目标元素截图，或基于页面文本快照判断）`,
      };
    }
  }
  // 缩放 canvas 到最大宽度后转 JPEG data URL（超限等比缩放，白底无透明）
  function scaleCanvasDataUrl(canvas, maxW, quality) {
    maxW = Math.max(1, Math.min(parseInt(maxW, 10) || 1280, 4096));
    const scale = canvas.width > maxW ? maxW / canvas.width : 1;
    const w = Math.max(1, Math.round(canvas.width * scale));
    const h = Math.max(1, Math.round(canvas.height * scale));
    if (scale === 1) {
      return { dataUrl: canvas.toDataURL("image/jpeg", quality), width: canvas.width, height: canvas.height };
    }
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(canvas, 0, 0, w, h);
    return { dataUrl: c.toDataURL("image/jpeg", quality), width: w, height: h };
  }
  // 缩略图：320px JPEG，base64 超长时降质/再缩（生成侧控制尺寸，保证持久化 JSON 不被 RESULT_CAP 截断）
  function makeThumbDataUrl(canvas) {
    let out = scaleCanvasDataUrl(canvas, 320, 0.6);
    if (out.dataUrl.length > 26000) out = scaleCanvasDataUrl(canvas, 320, 0.45);
    if (out.dataUrl.length > 26000) out = scaleCanvasDataUrl(canvas, 220, 0.45);
    return out;
  }
  // 视觉模型解读截图（visionModel 配置时启用）：主模型无视觉时，由独立视觉模型看图说话，
  // 结果以文本注入工具结果，主模型全程只见文本。返回解读文本；调用失败返回错误文本（不阻塞截图本身）。
  async function describeScreenshot(dataUrl, question) {
    const model = (chatSettings.visionModel || "").trim();
    if (!model) return null;
    const deltas = { content: "" };
    const prompt =
      "你是网页视觉分析助手。下面是一张网页截图的图片，请根据观察需求描述你实际看到的内容：" +
      "布局结构、可见文字（尽量完整列出）、元素状态（按钮/输入框/弹窗/加载等）、明显视觉问题（遮挡、错乱、空白）。" +
      "只描述真实可见的内容，不确定的不要臆测。" +
      (question ? `\n观察需求（重点回答）：${question}` : "") +
      `\n页面信息：${location.href.slice(0, 200)}`;
    try {
      await streamCompletionOnce(
        [
          { role: "system", content: prompt },
          { role: "user", content: [{ type: "image_url", image_url: { url: dataUrl } }] },
        ],
        (delta) => {
          if (delta.content) deltas.content += delta.content;
        },
        null,
        { tools: null, maxRetries: 1, model }
      );
    } catch (e) {
      return `[视觉模型解读失败: ${e.message}。请确认设置中「视觉模型」支持图片输入（如 gpt-4o / qwen-vl-max 等视觉模型）]`;
    }
    return deltas.content.trim() || "[视觉模型未返回解读内容]";
  }

  // ---------- 可复用 HTML iframe 渲染组件 ----------
  // 场景：verify_html 渲染验证；未来「在线可视化 HTML」预览。
  // mode: "sandbox"(默认) 隔离执行+错误桥捕获，不可截图；"same-origin" 可截图做视觉确认
  //       （HTML 内 JS 可访问父页面，仅用于验证可信 HTML）。
  // visible: true 挂到页面右下角预览浮层（单例容器，用户可见可关闭，也是视觉截图目标）。
  // 错误桥：srcdoc 顶部注入脚本，postMessage 上报 JS 运行时错误/未捕获拒绝/资源加载失败；
  //        sandbox 无 allow-same-origin（opaque origin）碰不到父页面 DOM，消息通道不受同源限制。
  const HTML_FRAME_BRIDGE =
    "<script>(function(){var W=window,D=document;function post(t,d){try{W.parent.postMessage({__waFrameErr:true,err:Object.assign({type:t},d)},'*')}catch(e){}}" +
    "W.addEventListener('error',function(ev){if(ev.target&&ev.target!==W)return;post('js-error',{message:ev.message||'unknown error',source:ev.filename?(ev.filename+(ev.lineno?':'+ev.lineno:'')):''})},true);" +
    "W.addEventListener('unhandledrejection',function(ev){var r=ev.reason;post('unhandledrejection',{message:r?(r.message||String(r)).slice(0,300):'unhandledrejection'})},true);" +
    "try{var _e=W.console&&W.console.error;W.console.error=function(){var m=Array.prototype.slice.call(arguments).map(function(a){if(a&&a.message!=null)a=a.message+(a.stack?('\\n'+a.stack.slice(0,200)):'');try{return typeof a==='string'?a:JSON.stringify(a)}catch(err){return String(a)}}).join(' ');post('console-error',{message:m.slice(0,300)});if(_e)_e.apply(W.console,arguments)};}catch(e){}" +
    "D.addEventListener('error',function(ev){var t=ev.target;if(t&&(t.tagName==='IMG'||t.tagName==='SCRIPT'||t.tagName==='LINK'))post('resource-error',{message:'资源加载失败: '+(t.src||t.href||t.tagName)})},true);" +
    "try{W.alert=W.confirm=W.prompt=function(){}}catch(e){}" +
    "})();</script>";
  let htmlFramePreviewBox = null;
  let htmlFrameCleanup = null; // 上一预览 frame 的监听清理（替换时先摘，防 window 监听累积）
  let dragSuppressClickUntil = 0; // 拖拽后短暂抑制 handle 内子元素 click（关闭按钮防拖动残留误触）
  // 通用拖拽：handle 为手柄（mousedown 开始），target 被移动。拖动后切 left/top 定位并 clamp 边界。
  // 拖拽遮罩：mousedown 后盖住全视口（透明 fixed），把鼠标事件引回外层文档。
  // iframe 内 mouseup 不冒泡到父 document（独立事件流），预览浮层/inline 卡片内的
  // iframe 会吞掉 mouseup → onUp 不执行 → 松手仍处于 resize/拖动态、之后移动鼠标还改尺寸。
  // 遮罩盖在 iframe 之上，事件必然落在外层文档并冒泡到 document（onUp 必然触发）。
  // 返回移除函数，onUp 时调用。
  function withDragMask() {
    const mask = el("div", "wa-drag-mask");
    document.body.appendChild(mask);
    return () => mask.remove();
  }
  // 通用可拖拽（makePanelDraggable / makeFabDraggable 合并于此）：handle 按下拖动 target。opts：
  //   origin "offset" 用 offsetLeft/Top（fixed 定位元素，面板/FAB）；默认 "rect"（getBoundingClientRect，浮动浮层）
  //   margin 视口边距（px），默认 0
  //   resetPos 拖后重置 right/bottom（由 right/bottom 定位切到 left/top），默认 true
  //   mask 加拖拽遮罩（目标含 iframe 时防 mouseup 被吞），默认 false
  //   suppressClick 拖后 300ms 内吞掉残留 click（防拖完误触关闭按钮），默认 false
  //   onDragEnd(target) 真正移动后回调（面板/FAB 持久化位置）
  function makeDraggable(handle, target, opts = {}) {
    const origin = opts.origin === "offset" ? "offset" : "rect";
    const margin = opts.margin != null ? opts.margin : 0;
    const resetPos = opts.resetPos !== false;
    const mask = !!opts.mask;
    const suppressClick = !!opts.suppressClick;
    const onDragEnd = opts.onDragEnd || null;
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      // 仅忽略「手柄内作为子元素的按钮」（✕ 关闭/头栏操作钮）；若手柄本身是 <button>（FAB 即 button），仍可拖动
      const hitBtn = e.target.closest && e.target.closest("button");
      if (hitBtn && hitBtn !== handle) return;
      e.preventDefault(); // 防拖拽过程选中文本
      const sx = e.clientX;
      const sy = e.clientY;
      const r = target.getBoundingClientRect();
      const ox = origin === "offset" ? target.offsetLeft : r.left;
      const oy = origin === "offset" ? target.offsetTop : r.top;
      const w = target.offsetWidth;
      const h = target.offsetHeight;
      let moved = false;
      const onMove = (ev) => {
        const dx = ev.clientX - sx;
        const dy = ev.clientY - sy;
        if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return; // 微抖不算拖动
        moved = true;
        target.style.left = clamp(ox + dx, margin, Math.max(margin, window.innerWidth - w - margin)) + "px";
        target.style.top = clamp(oy + dy, margin, Math.max(margin, window.innerHeight - h - margin)) + "px";
        if (resetPos) {
          target.style.right = "auto";
          target.style.bottom = "auto";
        }
      };
      const removeMask = mask ? withDragMask() : null;
      const onUp = () => {
        if (removeMask) removeMask();
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.body.style.userSelect = "";
        if (moved && onDragEnd) onDragEnd(target);
        if (moved && suppressClick) dragSuppressClickUntil = Date.now() + 300;
      };
      document.body.style.userSelect = "none";
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
    });
    // 捕获阶段拦截：拖拽残留 click 在到达子元素（关闭按钮）之前被吞掉（仅 suppressClick 生效时）
    handle.addEventListener(
      "click",
      (e) => {
        if (Date.now() < dragSuppressClickUntil) {
          e.stopPropagation();
          e.preventDefault();
        }
      },
      true
    );
  }
  function closeHtmlFramePreviewBox(box) {
    const b = box || htmlFramePreviewBox;
    if (!b) return;
    b.style.display = "none";
    const f = b.querySelector("iframe");
    if (f) f.remove();
  }
  function ensureHtmlFramePreviewBox() {
    if (htmlFramePreviewBox && document.body.contains(htmlFramePreviewBox)) return htmlFramePreviewBox;
    const box = el("div", "wa-html-frame-box");
    box.innerHTML = `<div class="wa-html-frame-head"><span>HTML 预览</span><button class="pc-icon-btn" title="关闭">✕</button></div>`;
    const closeButton = box.querySelector("button");
    closeButton.style.cssText = "box-sizing:border-box!important;width:26px!important;height:26px!important;padding:0!important;font-family:inherit!important;font-size:15px!important;line-height:1!important;letter-spacing:0!important;text-transform:none!important";
    closeButton.addEventListener("click", () => closeHtmlFramePreviewBox(box));
    document.body.appendChild(box);
    htmlFramePreviewBox = box;
    makeDraggable(box.querySelector(".wa-html-frame-head"), box, { mask: true, suppressClick: true });
    makeHtmlFrameResizable(box); // 右下角 resize 手柄
    return box;
  }
  // 预览浮层可调宽高：右下角手柄拖动（min 320×280；宽 max min(640, 视口-16)，高 max 视口-16，保持完整可见）
  function makeHtmlFrameResizable(box) {
    const handle = el("button", "wa-html-frame-resize");
    handle.title = "拖动调整大小";
    handle.style.cssText = "box-sizing:border-box!important;width:16px!important;height:16px!important;padding:0!important;font:inherit!important;letter-spacing:0!important;text-transform:none!important";
    box.appendChild(handle);
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const sw = box.offsetWidth;
      const sh = box.offsetHeight;
      const sx = e.clientX;
      const sy = e.clientY;
      const onMove = (ev) => {
        box.style.width = clamp(sw + (ev.clientX - sx), 320, Math.min(640, Math.max(320, window.innerWidth - 16))) + "px";
        box.style.height = clamp(sh + (ev.clientY - sy), 280, Math.max(280, window.innerHeight - 16)) + "px";
      };
      const removeMask = withDragMask(); // 拖拽遮罩：HTML 预览浮层含 iframe，拖进 iframe 松手 mouseup 被吞 → 松手仍 resize
      const onUp = () => {
        removeMask();
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
    });
  }
  async function createHtmlFrame(html, opts = {}) {
    const { mode = "sandbox", visible = false, width = 460, height = 560, timeout = 5000 } = opts;
    if (htmlFrameCleanup) {
      htmlFrameCleanup();
      htmlFrameCleanup = null;
    } // 替换上一帧：先摘监听
    const iframe = document.createElement("iframe");
    if (mode !== "same-origin") iframe.setAttribute("sandbox", "allow-scripts");
    iframe.style.cssText = "width:100%;height:100%;border:none;background:#fff";
    if (visible) {
      const box = ensureHtmlFramePreviewBox();
      box.style.display = "flex";
      box.style.width = width + "px";
      box.style.height = height + "px";
      const old = box.querySelector("iframe");
      if (old) old.remove();
      const head = box.querySelector(".wa-html-frame-head");
      box.insertBefore(iframe, head ? head.nextSibling : null);
    } else {
      // 离屏渲染：保留真实尺寸（响应式布局行为一致），移到视口外不可见
      iframe.style.cssText += "position:fixed;left:-9999px;top:0;width:" + width + "px;height:" + height + "px";
      document.body.appendChild(iframe);
    }
    iframe.srcdoc = HTML_FRAME_BRIDGE + "\n" + html;
    const errors = [];
    const onMsg = (e) => {
      const d = e.data;
      if (d && d.__waFrameErr && d.err) {
        errors.push({
          type: d.err.type,
          severity: d.err.type === "js-error" ? "error" : "warning",
          message: String(d.err.message || "未知错误").slice(0, 300),
          source: d.err.source || "",
        });
      }
    };
    window.addEventListener("message", onMsg);
    const cleanup = () => window.removeEventListener("message", onMsg);
    const waitSettled = (t = timeout) =>
      new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(failTimer);
          iframe.removeEventListener("load", onLoad);
          resolve(errors.slice());
        };
        const onLoad = () => setTimeout(finish, 800); // load 后再给 800ms 静默窗收集延迟错误
        iframe.addEventListener("load", onLoad);
        const failTimer = setTimeout(finish, t); // 超时兜底（死循环/长任务挂起）
      });
    // 固定窗口持续收集：不依赖 load（异步长任务的运行时错误可能发生在 load 后很远），
    // 每 400ms 检查 errors，有错误提前返回，到 total 返回当前快照。供 verify_js 等「代码可运行性」验证用
    const waitCollect = (total = 8000) =>
      new Promise((resolve) => {
        const t0 = Date.now();
        const tick = () => {
          const el = Date.now() - t0;
          if (errors.length || el >= total) resolve(errors.slice());
          else setTimeout(tick, 400);
        };
        setTimeout(tick, 400);
      });
    const destroy = () => {
      cleanup();
      iframe.remove();
    };
    const captureVisual = async () => {
      if (mode !== "same-origin") throw new Error("sandbox 模式（opaque origin）无法截图，需 same-origin 模式");
      const doc = iframe.contentDocument;
      if (!doc) throw new Error("iframe 文档不可访问");
      const h2c = await loadHtml2canvas();
      const w = doc.documentElement.scrollWidth || width;
      const h = doc.documentElement.scrollHeight || height;
      const canvas = await h2c(doc.documentElement, {
        useCORS: true,
        allowTaint: false,
        scale: Math.min(window.devicePixelRatio || 1, 1.5),
        imageTimeout: 6000,
        backgroundColor: "#ffffff",
        windowWidth: w,
        windowHeight: h,
        width: w,
        height: h,
        onclone: (cd) => {
          for (const img of cd.querySelectorAll("img")) {
            if (img.src && !/^(data:|blob:)/.test(img.src)) img.crossOrigin = "anonymous";
          }
        },
      });
      return canvas;
    };
    return {
      iframe,
      errors,
      waitSettled,
      waitCollect,
      destroy,
      captureVisual,
      keepPreview: () => {
        htmlFrameCleanup = cleanup;
      }, // 保留预览浮层（下次验证自动清理）
    };
  }

  // ---------- E. 自定义工具系统 ----------
  // GM_xmlhttpRequest 的 Promise 包装：绕过页面 CORS 抓任意 URL（供自定义工具/run_js 使用）。
  // options.signal：abort 时中断底层 GM 请求（用户点停止后网络工具立即取消，不必等 30s 超时）
  function gmFetch(url, options = {}) {
    // 轻量重试（网络层失败：onerror/超时）：web_search/fetch_url 传 retries:2 等，网络抖动自动重试。
    // abort 时不重试（用户点停止立即中断）；状态码失败（非 2xx）返回 {ok:false} 不在此重试（调用方自行判断）
    const retries = Math.min(parseInt(options.retries, 10) || 0, 3);
    const attempt = (n) =>
      gmFetchOnce(url, options).catch((err) => {
        if (n >= retries || (options.signal && options.signal.aborted)) throw err;
        const delay = 1000 * Math.pow(2, n); // 1s/2s/4s
        console.warn(`[web-assist] GM 请求失败，${delay}ms 后重试（${n + 1}/${retries}）: ${err.message}`);
        return new Promise((r) => setTimeout(r, delay)).then(() => attempt(n + 1));
      });
    return attempt(0);
  }
  // gmFetch 单次请求（GM_xmlhttpRequest 绕过页面 CORS；不可用时降级页面 fetch）
  function gmFetchOnce(url, options = {}) {
    if (typeof GM_xmlhttpRequest === "function") {
      return new Promise((resolve, reject) => {
        const timeoutMs = Math.min(parseInt(options.timeout, 10) || 30000, 30000); // 默认 30s，可传短超时（如 server 本地 8s），上限 30s
        const req = GM_xmlhttpRequest({
          method: options.method || "GET",
          url,
          headers: options.headers || {},
          data: options.body,
          responseType: options.responseType || "text",
          timeout: timeoutMs,
          onload: (r) => {
            const ok = r.status >= 200 && r.status < 300;
            const base = { ok, status: r.status };
            if ((options.responseType || "text") === "arraybuffer") {
              // 二进制响应（如 TTS MP3）：GM 的 r.response 为 ArrayBuffer
              base.arrayBuffer = () => Promise.resolve(r.response || new ArrayBuffer(0));
            } else {
              base.text = () => Promise.resolve(r.responseText);
              base.json = () => {
                try {
                  return Promise.resolve(JSON.parse(r.responseText));
                } catch (e) {
                  return Promise.reject(e);
                }
              };
            }
            resolve(base);
          },
          onerror: (r) =>
            reject(
              new Error(
                `GM_xmlhttpRequest 网络错误${r && r.error ? "：" + r.error : ""}（若为跨域被拦，请确认脚本 @connect 声明包含该域名，且该站点可访问）`
              )
            ),
          ontimeout: () => reject(new Error(`GM_xmlhttpRequest 超时(${Math.round(timeoutMs / 1000)}s)`)),
        });
        if (options.signal) {
          if (options.signal.aborted) {
            try {
              req.abort();
            } catch (e) {}
          } else {
            options.signal.addEventListener(
              "abort",
              () => {
                try {
                  req.abort();
                } catch (e) {}
              },
              { once: true }
            );
          }
        }
      });
    }
    return fetch(url, options);
  }
  // GM 流式请求：绕过页面 CSP 的 SSE 流式读取（GM_xmlhttpRequest 的 onprogress 增量解析）。
  // 返回 {ok, status, body:{getReader}}，与 fetch Response.body 结构兼容。
  function gmStreamFetch(url, options) {
    return new Promise((resolve, reject) => {
      const queue = []; // 待消费文本块
      let waiter = null; // 挂起的 read()
      let finished = false;
      let lastLen = 0;
      let settled = false;
      const deliver = (text) => {
        if (waiter) {
          const w = waiter;
          waiter = null;
          w({ done: false, value: text });
        } else {
          queue.push(text);
        }
      };
      const req = GM_xmlhttpRequest({
        method: options.method || "GET",
        url,
        headers: options.headers || {},
        data: options.body,
        responseType: "text",
        timeout: options.timeout || 60000,
        onprogress: (e) => {
          // Tampermonkey 的 onprogress 事件对象没有 responseText（只有 loaded/total 进度）；
          // 必须通过闭包访问请求对象 req.responseText（累计文本）再 slice 增量，否则流式不生效、
          // 内容会一次性在 onload 交付（表现为 thinking/content 一次性吐出）
          const full = (req && req.responseText) || (e && e.responseText) || "";
          const newText = full.slice(lastLen);
          lastLen = full.length;
          if (newText) deliver(newText);
        },
        onload: (r) => {
          const full = (req && req.responseText) || (r && r.responseText) || "";
          const newText = full.slice(lastLen);
          lastLen = full.length;
          if (settled) return;
          settled = true;
          if (r.status >= 200 && r.status < 300) {
            if (newText) deliver(newText);
            finished = true;
            resolve({
              ok: true,
              status: r.status,
              body: {
                getReader: () => ({
                  read: () =>
                    new Promise((res2) => {
                      if (queue.length) res2({ done: false, value: queue.shift() });
                      else if (finished) res2({ done: true });
                      else waiter = res2;
                    }),
                  // 与 fetch reader 接口对齐（收到 [DONE] 后调用）：唤醒挂起的 read，中止底层 GM 请求
                  cancel: () => {
                    finished = true;
                    if (waiter) {
                      const w = waiter;
                      waiter = null;
                      w({ done: true, value: undefined });
                    }
                    try {
                      req.abort();
                    } catch (e) {}
                    return Promise.resolve();
                  },
                }),
              },
            });
          } else {
            reject(new Error(`HTTP ${r.status}`));
          }
        },
        onerror: (r) => {
          if (settled) return;
          settled = true;
          reject(new Error(`GM_xmlhttpRequest 网络错误${r && r.error ? "：" + r.error : ""}`));
        },
        ontimeout: () => {
          if (settled) return;
          settled = true;
          reject(new Error("GM_xmlhttpRequest 超时(60s)"));
        },
        onabort: () => {
          if (settled) return;
          settled = true;
          reject(new DOMException("Aborted", "AbortError"));
        },
      });
      // 外部 signal（连接超时/用户停止）联动 abort
      if (options.signal) {
        if (options.signal.aborted) {
          try { req.abort(); } catch (e) {}
        } else {
          options.signal.addEventListener("abort", () => {
            try { req.abort(); } catch (e) {}
          }, { once: true });
        }
      }
    });
  }
  // ---- 网络层统一入口（油猴 GM / 页面 fetch 的适配点：扩展/库形态只改这里）----
  // stream:true 流式 → fetch 优先（真流式逐块）、GM 回退（CSP 被拦）；false 普通请求 → GM 优先（CORS 豁免）、fetch 回退。
  // 返回 fetch Response 兼容对象（含 body.getReader / text）；非 2xx 抛 "HTTP <status> <body前300字符>"，
  // 网络失败抛原始错误（TypeError 等），由调用方按既有规则转译。
  async function request(url, options = {}) {
    const { method = "GET", headers = {}, body, signal, timeout, stream = false } = options;
    if (stream) {
      try {
        const res = await fetch(url, { method, headers, body, signal });
        if (res.ok) return res;
        let text = "";
        try { text = await res.text(); } catch (e) {}
        throw new Error(`HTTP ${res.status} ${text.slice(0, 300)}`);
      } catch (e) {
        if (signal && signal.aborted) throw e;
        if (/^HTTP \d+/.test(String((e && e.message) || ""))) throw e; // HTTP 状态码错误：GM 同样会失败，直接抛
        if (typeof GM_xmlhttpRequest !== "function") throw e;
        console.warn(`[web-assist] fetch 被拦截（CSP/CORS），回退 GM_xmlhttpRequest: ${e.message}`);
        const r = await gmStreamFetch(url, { method, headers, body, signal, timeout });
        if (r.ok) return r;
        throw new Error(`HTTP ${r.status}`);
      }
    }
    if (typeof GM_xmlhttpRequest === "function") {
      return gmFetchOnce(url, { method, headers, body, signal, timeout });
    }
    return fetch(url, { method, headers, body, signal });
  }
  // 编译自定义工具 implementation：把 __wa/window 作为闭包变量注入，
  // 避免沙箱全局（new Function 的解析目标）与挂载对象不一致导致 "__wa is not defined"
  function compileImplementation(implementation) {
    const implSrc = String(implementation || "").trim();
    const wrapper = new Function("__wa", "window", `"use strict"; return (${implSrc});`);
    const h = (typeof window !== "undefined" && window.__wa) || GLOBAL.__wa || {};
    return wrapper(h, window);
  }
  // 页面级 helper（挂 window.__wa，自定义工具 implementation 里可直接用 __wa.xxx）
  function ensurePageHelpers() {
    if (window.__wa) return;
    window.__wa = {
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      $: (sel) => document.querySelector(sel),
      $$: (sel) => Array.from(document.querySelectorAll(sel)),
      click: (sel) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        el.click();
        return true;
      },
      text: (sel) => {
        const el = document.querySelector(sel);
        return el ? (el.innerText || el.value || "").trim() : "";
      },
      input: (sel, val) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
          Object.getOwnPropertyDescriptor(proto, "value").set.call(el, String(val));
        } else {
          el.textContent = String(val);
        }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      },
      json: (v) => JSON.stringify(v),
      // 跨域请求（GM_xmlhttpRequest 绕过 CORS；不可用时降级页面 fetch）
      gmFetch: (url, opts) => gmFetch(url, opts),
      // 站点工具运行时注册 API：页面脚本（如 pikpak 适配层）可注入本站专属工具——
      // 传 tools 定义 + implementation（函数或字符串）+ context（注入实现第二参数）。
      // 默认内存态（刷新失效，脚本更新即改即用）；persist:true 写入本站工具持久化。
      // 安全边界：同名工具默认拒绝（内置工具永不可覆盖）；注入工具不进子代理只读集；
      // 注册成功即时生效并 notify 提示。
      registerTools: (opts) => registerSiteTools(opts),
    };
  }
  // 站点工具注册实现（见 __wa.registerTools）：校验 → 冲突处理 → context 包装 → 生效
  function registerSiteTools(opts) {
    if (!opts || !Array.isArray(opts.tools)) {
      return { ok: false, error: "tools 需为数组" };
    }
    const ctx = opts.context && typeof opts.context === "object" ? opts.context : {};
    const registered = [];
    const errors = [];
    for (const t of opts.tools) {
      if (!t || typeof t !== "object") {
        errors.push("工具条目需为对象");
        continue;
      }
      const name = String(t.name || "");
      if (!name || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
        errors.push(`工具 name 非法（需字母开头）：${JSON.stringify(t.name)}`);
        continue;
      }
      if (!t.description || typeof t.description !== "string") {
        errors.push(`工具 ${name} 缺少 description`);
        continue;
      }
      if (TOOL_IMPL[name]) {
        errors.push(`工具 ${name} 与内置工具同名，拒绝注册（内置不可覆盖）`);
        continue;
      }
      const existing = customTools.findIndex((x) => x.name === name);
      if (existing !== -1) {
        if (customTools[existing].source === "site-injected" && opts.replace) {
          customTools.splice(existing, 1); // 注入工具之间可覆盖（脚本重载/多实例幂等）
        } else if (!opts.replace) {
          errors.push(`工具 ${name} 已存在（注册方可用 replace:true 覆盖此前注入的同名工具）`);
          continue;
        } else {
          errors.push(`工具 ${name} 已存在（用户定义/本站工具，注入不可覆盖）`);
          continue;
        }
      }
      let impl;
      if (typeof t.implementation === "function") {
        impl = t.implementation;
      } else if (typeof t.implementation === "string") {
        try {
          impl = compileImplementation(t.implementation);
        } catch (e) {
          errors.push(`工具 ${name} 编译失败：${e.message}`);
          continue;
        }
        if (typeof impl !== "function") {
          errors.push(`工具 ${name} 的 implementation 需为一个函数`);
          continue;
        }
      } else {
        errors.push(`工具 ${name} 缺少 implementation（函数或函数体字符串）`);
        continue;
      }
      // context 作为第二参数注入（注册方闭包：store/token/API 等页面内部状态）
      const fn = impl;
      const wrapped = (args) => Promise.resolve(fn(args, ctx));
      customTools.push({
        name,
        def: customToolDef({ ...t, parameters: t.parameters, name, description: t.description }),
        impl: wrapped,
        ctx,
        source: "site-injected",
      });
      registered.push(name);
    }
    if (opts.persist) {
      // 持久化仅支持字符串实现（函数闭包无法序列化，重启后编译的 ctx 参数会丢失）：
      // 按 name 合并进本站工具（localStorage 域名隔离），不覆盖注册方之外的已有工具
      const persistable = opts.tools.filter(
        (t) => registered.includes(String(t.name)) && typeof t.implementation === "string"
      );
      if (persistable.length) {
        const arr = parseRawArray(chatSettings.siteToolsRaw).filter(
          (x) => !persistable.some((t) => String(t.name) === String(x.name))
        );
        for (const t of persistable) {
          arr.push({
            name: String(t.name),
            description: String(t.description),
            parameters: normalizeSchema(t.parameters),
            implementation: String(t.implementation),
          });
        }
        chatSettings.siteToolsRaw = JSON.stringify(arr);
        saveSettings({ siteToolsRaw: chatSettings.siteToolsRaw });
      }
      const fnOnly = registered.filter((n) =>
        opts.tools.some((t) => t.name === n && typeof t.implementation === "function")
      );
      if (fnOnly.length) {
        console.warn(
          `[web-assist] registerTools: 函数实现无法持久化（${fnOnly.join(", ")} 仅本次会话生效，持久化请用字符串实现 + context）`
        );
      }
    }
    if (registered.length) {
      notify(`📥 页面脚本注册了 ${registered.length} 个本站工具：${registered.join(", ")}`, "info");
    }
    if (errors.length) {
      console.warn(`[web-assist] registerTools 部分注册失败：${errors.join("；")}`);
      return { ok: registered.length > 0, registered, errors };
    }
    return { ok: true, registered };
  }

  // 规范化参数 schema：强制 type:"object"，只保留 properties/required，
  // 防止模型传入空对象/缺 type 导致 provider 报 "schema must be type object"
  function normalizeSchema(schema) {
    if (!schema || typeof schema !== "object") return { type: "object", properties: {} };
    const s = { type: "object", properties: {} };
    if (schema.properties && typeof schema.properties === "object") s.properties = schema.properties;
    if (Array.isArray(schema.required)) s.required = schema.required;
    return s;
  }
  function customToolDef(t) {
    return {
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: normalizeSchema(t.parameters),
      },
    };
  }
  // 从指定 raw 解析工具 JSON 数组（失败返回空数组）
  function parseRawArray(raw) {
    try {
      const a = JSON.parse(String(raw || "").trim());
      return Array.isArray(a) ? a : [];
    } catch (e) {
      return [];
    }
  }
  // 校验并编译一条工具定义；返回 {ok, error?, compiled?}（作用域内逐条校验，坏条目终止该作用域）
  function compileToolList(arr) {
    const compiled = [];
    for (const t of arr) {
      if (!t || typeof t !== "object") return { ok: false, error: "工具条目格式错误（应为对象）" };
      if (!t.name || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(t.name)) {
        return { ok: false, error: `工具 name 非法（需字母开头）：${JSON.stringify(t.name)}` };
      }
      if (!t.description || typeof t.description !== "string") {
        return { ok: false, error: `工具 ${t.name} 缺少 description` };
      }
      if (typeof t.implementation !== "string" || !t.implementation.trim()) {
        return { ok: false, error: `工具 ${t.name} 缺少 implementation（JS 函数体字符串）` };
      }
      let fn;
      try {
        fn = compileImplementation(t.implementation);
      } catch (e) {
        return { ok: false, error: `工具 ${t.name} 编译失败：${e.message}` };
      }
      if (typeof fn !== "function") {
        return { ok: false, error: `工具 ${t.name} 的 implementation 需为一个函数（如 async (args) => {...}）` };
      }
      compiled.push({ name: t.name, def: customToolDef(t), impl: fn });
    }
    return { ok: true, compiled };
  }
  // 编译全部自定义工具：全局（GM 跨域）+ 本站（localStorage）。两个作用域独立校验，互不影响。
  // 保留 registerTools 注入的运行时工具（site-injected），避免重编译后被清掉
  function compileCustomTools() {
    const injected = customTools.filter((t) => t.source === "site-injected");
    customTools = [];
    for (const [label, raw] of [
      ["全局", chatSettings.globalToolsRaw],
      ["本站", chatSettings.siteToolsRaw],
    ]) {
      if (!String(raw || "").trim()) continue;
      let arr;
      try {
        arr = JSON.parse(raw);
      } catch (e) {
        notify(`${label}工具 JSON 解析失败：${e.message}`, "error");
        continue;
      }
      if (!Array.isArray(arr)) {
        notify(`${label}工具应为 JSON 数组，例如 [{"name":"...",...}]`, "error");
        continue;
      }
      const r = compileToolList(arr);
      if (!r.ok) {
        notify(`${label}工具 ${r.error}`, "error");
        continue;
      }
      customTools.push(...r.compiled);
    }
    customTools.push(...injected);
    updateToolsBadge(); // 自定义工具变化后同步 FAB 徽标
    return true;
  }
  async function runCustomTool(ct, args) {
    try {
      const r = await withToolTimeout(ct.impl(args, ct.ctx), ct.name, ctxSignal());
      return { ok: true, result: serializeResult(r) };
    } catch (e) {
      return { ok: false, error: `自定义工具 ${ct.name} 执行异常: ${e.message}` };
    }
  }

  // ---------- F1. 阅读标注系统（高亮/注释，TextQuote 定位 + localStorage 持久化） ----------
  // 定位策略：不存 XPath（页面结构变化即失效），存「被标注文本 + 前后文引用」，
  // 恢复时在页面文本中重新匹配（native findText → Firefox 手写匹配 → 归一化降级）。
  // mark 包裹不改变文本内容；删除标注时解包（子节点移回），页面原文一字不差。
  function getAnnotations() {
    try {
      const a = JSON.parse(localStorage.getItem(LS_ANNOTATIONS) || "[]");
      return Array.isArray(a) ? a : [];
    } catch (e) {
      return [];
    }
  }
  function saveAnnotations(arr) {
    try {
      localStorage.setItem(LS_ANNOTATIONS, JSON.stringify(arr.slice(-MAX_ANNOTATIONS)));
    } catch (e) {
      console.log(`saveAnnotations err: ${e.message}`);
    }
  }
  // URL 匹配：精确 href → 降级同源同 pathname（容忍 query/hash 变化）
  function isAnnForThisPage(a) {
    if (!a || !a.url) return false;
    if (a.url === location.href) return true;
    try {
      const u1 = new URL(a.url);
      const u2 = new URL(location.href);
      if (u1.origin === u2.origin && u1.pathname === u2.pathname) return true;
    } catch (e) {}
    return false;
  }
  // 空白归一（存储与匹配两端一致；含 &nbsp; 等 \s 字符）
  function normalizeText(s) {
    return String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  }
  const WA_SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "OPTION", "SVG"]);
  // 全页文本 run 缓冲：{node, text, start, end}（start/end 为累计偏移）。单次扫描，跳过自身 UI 与无意义子树
  function buildTextRuns() {
    const runs = [];
    const root = document.body || document.documentElement;
    if (!root) return runs;
    let acc = 0;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (WA_SKIP_TAGS.has(p.tagName)) return NodeFilter.FILTER_REJECT;
        // 排除自身 UI 与页面工具文本块（工具 JSON 文本不参与标注匹配/正文摘要）
        if (p.closest && p.closest("#webassist-root")) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n;
    while ((n = walker.nextNode())) {
      const text = n.nodeValue || "";
      if (!text) continue;
      runs.push({ node: n, text, start: acc, end: acc + text.length });
      acc += text.length;
    }
    return runs;
  }
  // 累计偏移 → 文本节点（含「偏移到页尾」边界）
  function makeRangeFromOffsets(runs, p, q) {
    const at = (offset) => {
      for (const r of runs) {
        if (offset <= r.end) return { node: r.node, ci: offset - r.start };
      }
      const last = runs[runs.length - 1];
      return last ? { node: last.node, ci: last.text.length } : null;
    };
    const a = at(p);
    const b = at(q);
    if (!a || !b) return null;
    const range = document.createRange();
    try {
      range.setStart(a.node, a.ci);
      range.setEnd(b.node, b.ci);
      return range;
    } catch (e) {
      return null;
    }
  }
  // 节点/偏移 → 累计偏移（Range 起点/终点定位）
  function offsetForNode(runs, node, off) {
    if (node.nodeType === 3) {
      for (const r of runs) {
        if (r.node === node) return r.start + Math.min(off, r.text.length);
      }
      return null;
    }
    if (node.nodeType === 1) {
      for (const r of runs) {
        if (r.node.parentElement && node.contains(r.node)) return r.start;
      }
    }
    return null;
  }
  // 标注区间前后 ~40 字符上下文（存引用，恢复时消歧）
  function contextAround(range, runs) {
    runs = runs || buildTextRuns();
    const fullRaw = runs.map((r) => r.text).join("");
    const p = offsetForNode(runs, range.startContainer, range.startOffset);
    const q = offsetForNode(runs, range.endContainer, range.endOffset);
    if (p == null || q == null) return { before: "", after: "" };
    return {
      before: normalizeText(fullRaw.slice(Math.max(0, p - 40), p)).slice(-40),
      after: normalizeText(fullRaw.slice(q, q + 40)).slice(0, 40),
    };
  }
  // 多候选消歧：用 before/after 上下文评分选最佳
  function pickBestCandidate(fullRaw, candidates, q) {
    if (candidates.length <= 1) return candidates.length ? candidates[0] : null;
    let best = null;
    let bestScore = -1;
    for (const idx of candidates) {
      let score = 0;
      const before = fullRaw.slice(Math.max(0, idx - 40), idx);
      const after = fullRaw.slice(idx + q.text.length, idx + q.text.length + 40);
      if (q.before && normalizeText(before).includes(normalizeText(q.before))) score += 2;
      if (q.after && normalizeText(after).includes(normalizeText(q.after))) score += 2;
      if (score > bestScore) {
        bestScore = score;
        best = idx;
      }
    }
    return best;
  }
  // Firefox 兜底手写匹配：原文精确 → 归一化降级（容忍空白差异）
  function locateQuoteManual(q, runs) {
    runs = runs || buildTextRuns();
    if (!runs.length) return null;
    const text = normalizeText(q.text);
    if (!text) return null;
    const fullRaw = runs.map((r) => r.text).join("");
    // 1) 原文精确匹配
    const candidates = [];
    let from = 0;
    let idx;
    while ((idx = fullRaw.indexOf(text, from)) !== -1) {
      candidates.push(idx);
      from = idx + 1;
      if (candidates.length > 50) break;
    }
    if (candidates.length) {
      const best = pickBestCandidate(fullRaw, candidates, q);
      if (best != null) return makeRangeFromOffsets(runs, best, best + text.length);
    }
    // 2) 归一化降级（页面空白/换行与存储不一致时）
    const norm = locateQuoteNormalized(runs, q);
    if (norm) return norm;
    return null;
  }
  // 归一化全文索引：每个 run 记录 normText/normStart/normMap（原始字符 → norm 位置映射）
  function buildNormRuns(runs) {
    let acc = 0;
    for (const r of runs) {
      const t = r.text;
      const map = new Uint32Array(t.length);
      const norm = [];
      let ni = 0;
      let prevSpace = true; // run 起始视为已空白，run 内连续空白只留一个空格
      for (let ci = 0; ci < t.length; ci++) {
        const ch = t[ci];
        if (/\s/.test(ch)) {
          map[ci] = ni > 0 ? ni - 1 : 0;
          if (!prevSpace) {
            norm.push(" ");
            ni++;
            prevSpace = true;
          }
        } else {
          map[ci] = ni;
          norm.push(ch);
          ni++;
          prevSpace = false;
        }
      }
      r.normText = norm.join("");
      r.normMap = map;
      r.normStart = acc;
      r.normEnd = acc + r.normText.length;
      acc = r.normEnd;
    }
    return acc;
  }
  // norm 位置 → 原始文本节点（二分 + run 内反查 map）
  function normToSource(runs, normIdx) {
    let lo = 0;
    let hi = runs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (normIdx < runs[mid].normStart) hi = mid - 1;
      else if (normIdx >= runs[mid].normEnd) lo = mid + 1;
      else {
        lo = mid;
        hi = mid;
      }
    }
    const r = runs[lo];
    if (!r || normIdx < r.normStart || normIdx >= r.normEnd) return null;
    const local = normIdx - r.normStart;
    for (let ci = 0; ci < r.normMap.length; ci++) {
      if (r.normMap[ci] === local) return { node: r.node, ci };
    }
    return null;
  }
  function locateQuoteNormalized(runs, q) {
    const text = normalizeText(q.text);
    if (!text) return null;
    buildNormRuns(runs);
    let normChars = "";
    for (const r of runs) normChars += r.normText;
    const candidates = [];
    let from = 0;
    let idx;
    while ((idx = normChars.indexOf(text, from)) !== -1) {
      candidates.push(idx);
      from = idx + 1;
      if (candidates.length > 50) break;
    }
    if (!candidates.length) return null;
    let best = null;
    let bestScore = -1;
    for (const nIdx of candidates) {
      const before = normChars.slice(Math.max(0, nIdx - 40), nIdx);
      const after = normChars.slice(nIdx + text.length, nIdx + text.length + 40);
      let score = 0;
      if (q.before && before.includes(normalizeText(q.before))) score += 2;
      if (q.after && after.includes(normalizeText(q.after))) score += 2;
      if (score > bestScore) {
        bestScore = score;
        best = nIdx;
      }
    }
    if (best == null) return null;
    const a = normToSource(runs, best);
    const b = normToSource(runs, best + text.length - 1);
    if (!a || !b) return null;
    const range = document.createRange();
    try {
      range.setStart(a.node, a.ci);
      range.setEnd(b.node, b.ci + 1);
      return range;
    } catch (e) {
      return null;
    }
  }
  // native findText（Chrome/Safari）：单候选 + 上下文验证，失败交给 manual 兜底
  function findTextNative(q, runs) {
    const text = q.text || "";
    if (!text) return null;
    const root = document.body || document.documentElement;
    const range = document.createRange();
    range.selectNodeContents(root);
    try {
      if (typeof range.findText !== "function") return null;
      if (!range.findText(text)) return null;
      const start = range.startContainer;
      if (start && start.closest && start.closest("#webassist-root")) return null;
      if (q.before || q.after) {
        const ctx = contextAround(range.cloneRange(), runs);
        if (q.before && !ctx.before.includes(normalizeText(q.before))) return null;
        if (q.after && !ctx.after.includes(normalizeText(q.after))) return null;
      }
      return range;
    } catch (e) {
      return null;
    }
  }
  // 定位入口：native → manual（原文 → 归一化降级）。runs 可复用（批量渲染时一次构建）
  function locateQuote(q, runs) {
    const native = findTextNative(q, runs);
    if (native) return native;
    return locateQuoteManual(q, runs);
  }
  // 用 mark 包裹选区（splitText + 逐文本节点包裹，不改变文本内容）。
  // 允许重复标注：同一区域可叠加多条高亮/注释（嵌套 mark，删除时解包各自层级互不影响）
  // 用 mark 包裹选区：就地 split 文本节点 + 逐片段包裹，**不 extractContents**（不移动选区内的元素/链接等结构）。
  // 允许重复标注：同一区域可叠加多条高亮/注释（嵌套 mark，删除时解包各自层级互不影响）。
  // 删除时解包 + parent.normalize() 合并 split 拆出的相邻文本节点，尽量恢复原始结构。
  function wrapRange(range, id, color, hasNote) {
    try {
      // 快照 range 边界（splitText 会联动更新 range，先存引用，循环里不再依赖 range）
      const startNode = range.startContainer;
      const startOff = range.startOffset;
      const endNode = range.endContainer;
      const endOff = range.endOffset;
      // 收集被 range 覆盖的全部文本节点（部分覆盖也算）。
      // 注意：选区完全在一个文本节点内时，commonAncestorContainer 就是该文本节点本身，
      // TreeWalker 不遍历 root 自身（从 root 的子节点开始）→ 需单独加入，否则误判「选区不含文本」
      const root = range.commonAncestorContainer;
      const nodes = [];
      if (root.nodeType === 3) {
        nodes.push(root);
      } else {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = walker.nextNode())) {
          if (range.intersectsNode(n)) nodes.push(n);
        }
      }
      let wrapped = 0;
      for (const node of nodes) {
        let start = 0;
        let end = node.nodeValue.length;
        if (node === startNode) start = startOff;
        if (node === endNode) end = endOff;
        if (start >= end) continue;
        // split 出选中片段：node 保留 [0,start)，frag 为 [start, len)；再切走尾部得到 [start, end)
        const frag = node.splitText(start);
        frag.splitText(end - start);
        const mark = document.createElement("mark");
        // 注释 icon 走起点锚点（.wa-note-anchor），包裹 mark 只做背景标记
        mark.className = `wa-hl wa-hl-c-${color || "yellow"}` + (hasNote ? " wa-has-note" : "");
        mark.dataset.waHl = id;
        frag.parentNode.insertBefore(mark, frag);
        mark.appendChild(frag);
        wrapped++;
      }
      return wrapped ? { ok: true, wrapped } : { ok: false, error: "选区不含文本，无法标注" };
    } catch (e) {
      return { ok: false, error: `标注失败: ${e.message}` };
    }
  }
  // 翻译包裹：把 range 内文本包成 .wa-xlate mark（下划线标记，不改变文本内容）。跨元素多段。
  // 与 wrapRange 同构但包裹为翻译 mark；icon 走起点锚点（.wa-xlate-anchor），mark 本身不显示图标
  function wrapXlateRange(range, id) {
    try {
      const startNode = range.startContainer;
      const startOff = range.startOffset;
      const endNode = range.endContainer;
      const endOff = range.endOffset;
      const root = range.commonAncestorContainer;
      const nodes = [];
      if (root.nodeType === 3) {
        nodes.push(root);
      } else {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = walker.nextNode())) {
          if (range.intersectsNode(n)) nodes.push(n);
        }
      }
      let wrapped = 0;
      for (const node of nodes) {
        let start = 0;
        let end = node.nodeValue.length;
        if (node === startNode) start = startOff;
        if (node === endNode) end = endOff;
        if (start >= end) continue;
        const frag = node.splitText(start);
        frag.splitText(end - start);
        const mark = document.createElement("mark");
        mark.className = "wa-xlate";
        mark.dataset.waXlate = id;
        frag.parentNode.insertBefore(mark, frag);
        mark.appendChild(frag);
        wrapped++;
      }
      return wrapped ? { ok: true, wrapped } : { ok: false, error: "选区不含文本，无法翻译标记" };
    } catch (e) {
      return { ok: false, error: `翻译标记失败: ${e.message}` };
    }
  }
  // 注释锚点：起点零宽锚点承载注释 icon（右上角排开，不占布局）；与翻译锚点/对话锚点同层相邻
  function insertNoteAnchorAt(range, id) {
    const mark = el("mark", "wa-note-anchor");
    mark.dataset.waHl = id;
    mark.title = "注释（点击查看）";
    insertAnchorMarkAt(range, mark);
  }
  // ---------- F1.5. CSS Custom Highlight 引擎（可选渲染方式：设置 hlEngine=highlight 启用） ----------
  // 与 mark 引擎共享同一份持久化数据（text/before/after/color/note），仅视觉与交互载体不同：
  // mark 引擎＝逐文本节点包裹 <mark>（跨元素必为多段，社区共识做法）；
  // highlight 引擎＝CSS.highlights.set（真单段连续、零 DOM 污染、删除即还原），但高亮区域无 DOM 元素，
  //   交互改为「选区起点插空锚点 <mark class="wa-hl wa-hl-anchor">」承载 hover/点击/注释图标（复用现有委托）。
  // 浏览器要求：Chrome 105+ / Safari 17.2+ / Firefox 117+（2025 起全平台 Baseline）。
  const HIGHLIGHT_SUPPORTED = typeof CSS !== "undefined" && !!CSS.highlights;
  const hlColorName = (color) => "wa-hl-" + (WA_HL_ORDER.includes(color) ? color : "yellow");
  const hlCssColor = (color) => WA_HL_COLORS[WA_HL_ORDER.includes(color) ? color : "yellow"];
  let hlSets = {}; // color → Highlight（当前页已渲染集合，改色/删除用）
  let hlAnnRanges = new Map(); // annId → Range（当前页已渲染，删除/改色取 range）
  function getHlSet(color) {
    const name = hlColorName(color);
    if (!hlSets[name]) hlSets[name] = new Highlight();
    return hlSets[name];
  }
  // 刷新全部非空集合（空集合从 registry 删除，避免残留空高亮）
  function syncHlRegistry() {
    for (const [name, set] of Object.entries(hlSets)) {
      if (set.size) CSS.highlights.set(name, set);
      else CSS.highlights.delete(name);
    }
  }
  function makeHlAnchor(ann) {
    const mark = el("mark", "wa-hl wa-hl-anchor" + (ann.note ? " wa-has-note" : ""));
    mark.dataset.waHl = ann.id;
    mark.title = ann.note ? "注释（点击查看）" : "高亮（点击管理）";
    mark.style.setProperty("--wa-hl-c", hlCssColor(ann.color));
    return mark;
  }
  // 应用一条标注：range 加入对应颜色集合 + 选区起点插交互锚点
  function applyHighlightVisual(ann, range) {
    getHlSet(ann.color).add(range);
    hlAnnRanges.set(ann.id, range);
    syncHlRegistry();
    insertAnchorMarkAt(range, makeHlAnchor(ann));
    return { ok: true };
  }
  // 移除一条标注：颜色集合移除 range + 移除锚点
  function removeHighlightVisual(annId) {
    const range = hlAnnRanges.get(annId);
    if (range) {
      hlAnnRanges.delete(annId);
      for (const set of Object.values(hlSets)) set.delete(range);
      syncHlRegistry();
    }
    for (const m of Array.from(document.querySelectorAll(`mark.wa-hl-anchor[data-wa-hl="${CSS.escape(annId)}"]`))) m.remove();
  }
  // 更新颜色/注释：range 换集合 + 锚点样式同步
  function updateHighlightVisual(ann) {
    const range = hlAnnRanges.get(ann.id);
    if (range) {
      for (const set of Object.values(hlSets)) set.delete(range);
      getHlSet(ann.color).add(range);
      syncHlRegistry();
    }
    for (const m of Array.from(document.querySelectorAll(`mark.wa-hl-anchor[data-wa-hl="${CSS.escape(ann.id)}"]`))) {
      m.classList.toggle("wa-has-note", !!ann.note);
      m.style.setProperty("--wa-hl-c", hlCssColor(ann.color));
      m.title = ann.note ? "注释（点击查看）" : "高亮（点击管理）";
    }
  }
  // 清空两种引擎的全部标注视觉（切换引擎/重建前用）：解包 mark + 清 highlights + 删锚点
  function clearAllHighlightVisual() {
    for (const m of Array.from(document.querySelectorAll("mark.wa-hl:not(.wa-hl-anchor)"))) {
      const parent = m.parentNode;
      while (m.firstChild) parent.insertBefore(m.firstChild, m);
      m.remove();
    }
    if (HIGHLIGHT_SUPPORTED) {
      for (const name of Array.from(CSS.highlights.keys())) if (name.startsWith("wa-hl-")) CSS.highlights.delete(name);
    }
    for (const m of Array.from(document.querySelectorAll("mark.wa-hl-anchor"))) m.remove();
    for (const m of Array.from(document.querySelectorAll("mark.wa-note-anchor"))) m.remove(); // 注释锚点随高亮视觉一并清（重建时重插）
    hlSets = {};
    hlAnnRanges = new Map();
  }
  // 重建全部（页面加载/SPA 变化/引擎切换后）：locateQuote 得 range → 集合 + 锚点
  function renderHighlightAnnotations() {
    const anns = getAnnotations().filter(isAnnForThisPage);
    clearAllHighlightVisual();
    if (!anns.length) return 0;
    const runs = buildTextRuns();
    let rendered = 0;
    for (const a of anns) {
      const range = locateQuote({ text: a.text, before: a.before, after: a.after }, runs);
      if (!range) continue;
      getHlSet(a.color).add(range);
      hlAnnRanges.set(a.id, range);
      insertAnchorMarkAt(range, makeHlAnchor(a));
      rendered++;
    }
    syncHlRegistry();
    return rendered;
  }
  function isHighlightEngine() {
    return HIGHLIGHT_SUPPORTED && chatSettings.hlEngine === "highlight";
  }
  // 从已有 Range 创建标注（手动 UI 路径：选中文本后直接标注）
  function addAnnotationFromRange(range, opts) {
    const text = normalizeText(range.toString());
    if (!text) return { ok: false, error: "选中的文本为空" };
    // 允许重复标注（同一文本可叠加多条高亮/注释；嵌套 mark，删除解包互不影响）
    const id = uid("a_");
    const ctx = contextAround(range);
    const ann = {
      id,
      type: opts.type === "note" ? "note" : "highlight",
      url: location.href,
      text,
      before: ctx.before,
      after: ctx.after,
      color: WA_HL_ORDER.includes(opts.color) ? opts.color : (WA_HL_ORDER.includes(chatSettings.hlColor) ? chatSettings.hlColor : "yellow"),
      note: opts.note ? String(opts.note).trim() : "",
      ts: Date.now(),
    };
    const r = isHighlightEngine() ? applyHighlightVisual(ann, range) : wrapRange(range, id, ann.color, !!ann.note);
    if (!r.ok) return r;
    // 注释类型：起点插注释锚点（icon 入口，与翻译锚点同层排开）；纯高亮只保留背景
    if (!isHighlightEngine() && ann.type === "note") {
      try {
        insertNoteAnchorAt(range, id);
      } catch (e) {}
    }
    const anns = getAnnotations();
    anns.push(ann);
    saveAnnotations(anns);
    return { ok: true, id, message: ann.note ? "已添加注释" : "已高亮" };
  }
  // 按文本定位并标注（Agent 工具路径：annotate）
  function addAnnotationForText(type, text, color, note) {
    const t = normalizeText(text);
    if (!t) return { ok: false, error: "缺少 text" };
    const range = locateQuote({ text: t });
    if (!range) {
      return {
        ok: false,
        error: `在页面上找不到文本「${truncateText(t, 60)}」，请先用 get_page_text 获取原文再准确引用`,
      };
    }
    return addAnnotationFromRange(range, { type, color, note });
  }
  // 删除标注：解包 mark（子节点移回父节点，页面文本一字不差）后移除
  function deleteAnnotationById(id) {
    const anns = getAnnotations();
    const idx = anns.findIndex((a) => a.id === id && isAnnForThisPage(a));
    if (idx === -1) return false;
    if (isHighlightEngine()) {
      removeHighlightVisual(id); // 颜色集合移除 range + 删锚点
    } else {
      // CSS.escape 防 id 注入选择器（id 来自 Agent 参数时可能含特殊字符）
      for (const m of Array.from(document.querySelectorAll(`mark[data-wa-hl="${CSS.escape(id)}"]`))) {
        const parent = m.parentNode;
        while (m.firstChild) parent.insertBefore(m.firstChild, m);
        m.remove();
        // 合并 split 拆出的相邻文本节点，尽量恢复原始结构（碎片文本回到单个节点）
        parent.normalize();
      }
    }
    anns.splice(idx, 1);
    saveAnnotations(anns);
    return true;
  }
  // 编辑标注（注释/颜色）：持久化更新 + 同步 DOM（class 随颜色/是否有注释变化）
  function updateAnnotationById(id, { note, color } = {}) {
    const anns = getAnnotations();
    const ann = anns.find((a) => a.id === id && isAnnForThisPage(a));
    if (!ann) return false;
    if (note !== undefined) ann.note = String(note).trim();
    if (color !== undefined && WA_HL_ORDER.includes(color)) ann.color = color;
    saveAnnotations(anns);
    if (isHighlightEngine()) {
      updateHighlightVisual(ann);
    } else {
      document.querySelectorAll(`mark[data-wa-hl="${CSS.escape(id)}"]`).forEach((m, i) => {
        m.className = `wa-hl wa-hl-c-${ann.color}` + (ann.note ? " wa-has-note" : "");
      });
    }
    return true;
  }
  // 渲染本页标注（幂等：已渲染的跳过；定位失败的静默跳过并计数）。
  // runs 一次构建共享给全部标注定位（避免 N 条标注 × 全页扫描）
  function renderAnnotations() {
    if (isHighlightEngine()) return renderHighlightAnnotations();
    const anns = getAnnotations().filter(isAnnForThisPage);
    if (!anns.length) return 0;
    const runs = buildTextRuns();
    let rendered = 0;
    let missed = 0;
    for (const a of anns) {
      const existing = document.querySelector(`mark[data-wa-hl="${CSS.escape(a.id)}"]`);
      if (existing) {
        // 已有包裹 mark：note 类型确保注释锚点存在（老数据无锚点时，在首个 mark 前补插）
        if (
          a.type === "note" &&
          !document.querySelector(`mark.wa-note-anchor[data-wa-hl="${CSS.escape(a.id)}"]`)
        ) {
          try {
            const r2 = document.createRange();
            r2.setStartBefore(existing);
            r2.setEndBefore(existing);
            insertNoteAnchorAt(r2, a.id);
          } catch (e) {}
        }
        rendered++;
        continue;
      }
      const range = locateQuote({ text: a.text, before: a.before, after: a.after }, runs);
      if (!range) {
        missed++;
        continue;
      }
      if (wrapRange(range, a.id, a.color, !!a.note).ok) {
        // 允许嵌套（重复标注叠加渲染）；note 类型补起点注释锚点
        if (a.type === "note") {
          try {
            insertNoteAnchorAt(range, a.id);
          } catch (e) {}
        }
        rendered++;
      } else missed++;
    }
    if (missed) console.warn(`[web-assist] ${missed} 条标注未能在页面定位（文本可能已变化），已跳过`);
    return rendered;
  }
  // 恢复渲染：首次 + 2s/6s 补扫（覆盖懒加载正文；标注与对话锚点一并恢复）
  function renderAnnotationsWithRetry() {
    let i = 0;
    const delays = [0, 2000, 6000];
    const attempt = () => {
      if (i >= delays.length) return;
      const d = delays[i++];
      setTimeout(() => {
        renderAnnotations();
        renderAnchorConvos();
        renderTranslations();
        attempt();
      }, d);
    };
    attempt();
  }
  // URL 变化（SPA 路由）时重渲染：popstate/hashchange 即时 + 1s 轮询兜底 pushState
  function watchUrlChanges() {
    let lastUrl = location.href;
    const onUrl = () => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        setTimeout(() => {
          renderAnnotations();
          renderAnchorConvos();
          renderTranslations();
        }, 300);
      }
    };
    window.addEventListener("popstate", onUrl);
    window.addEventListener("hashchange", onUrl);
    setInterval(onUrl, 1000);
  }

  // ---------- F2. 对话锚点（「问 Agent」绑定选中段落：持久化对话 + hover 继续/删除） ----------
  // 与高亮/注释的重叠规则：锚点是「讨论入口」层，与高亮（视觉强调）/注释（批注）语义不同——
  // 允许重叠：锚点不包裹文本，仅在选区起点插行内 💬 标记（内容走 ::after，不污染文本匹配），
  // 起点文本节点被高亮 mark 包裹时插到 mark 前，DOM 不嵌套、hover/点击互不遮蔽；
  // 删除高亮（解包）不影响锚点，删除锚点不影响高亮。
  // 同一段落只允许一个锚点：创建/恢复时 intersectsNode 检测，重复问 Agent 复用已有对话。
  // 对话持久化（localStorage 按域名），TextQuote 定位恢复；关闭对话即保存，不丢失内容。
  const LS_ANCHOR_CONVOS = "wa_anchor_conversations";
  const MAX_ANCHOR_CONVOS = 20;
  let inlineAnchor = null; // 当前 inline 对话绑定的锚点 id（null=未绑定，正常发问必有绑定）
  function getAnchorConvos() {
    try {
      const a = JSON.parse(localStorage.getItem(LS_ANCHOR_CONVOS) || "[]");
      return Array.isArray(a) ? a : [];
    } catch (e) {
      return [];
    }
  }
  function saveAnchorConvos(arr) {
    try {
      localStorage.setItem(LS_ANCHOR_CONVOS, JSON.stringify(arr.slice(-MAX_ANCHOR_CONVOS)));
    } catch (e) {
      // 超配额（工具结果可达 2 万字符/条，多轮对话易超 5MB）：降级截断消息内容重试，避免静默丢对话
      try {
        const slim = arr.map((a) => ({
          ...a,
          messages: (a.messages || []).map((m) =>
            m.content && String(m.content).length > 8000
              ? { ...m, content: String(m.content).slice(0, 8000) + "…(已截断)" }
              : m
          ),
        }));
        localStorage.setItem(LS_ANCHOR_CONVOS, JSON.stringify(slim.slice(-MAX_ANCHOR_CONVOS)));
      } catch (e2) {
        console.log(`saveAnchorConvos err: ${e2.message}`);
      }
    }
  }
  function getAnchorConvById(id) {
    return getAnchorConvos().find((a) => a.id === id) || null;
  }
  // range 范围内是否已有锚点标记（同一段落只允许一个锚点）
  function anchorInRange(range) {
    for (const m of document.querySelectorAll("mark.wa-anchor")) {
      try {
        if (range.intersectsNode(m)) return m;
      } catch (e) {}
    }
    return null;
  }
  // 在 range 起点插入锚点标记：起点文本节点在高亮 mark 内时插到 mark 前；
  // 文本中间位置 splitText 切开后插在切点（整段文本一个文本节点时，直接插节点前会跑到行首）
  function insertAnchorMarkAt(range, mark) {
    const c = range.startContainer;
    const off = range.startOffset;
    if (c.nodeType === 3) {
      // 起点文本若在标记 mark（高亮/翻译包裹）内：插到最外层标记前——
      // 同段多标记（翻译+注释+未来类型）的锚点都在同一最外层位置相邻，图标自然水平排开
      let p = c.parentElement;
      let outer = null;
      while (p && p.classList && (p.classList.contains("wa-hl") || p.classList.contains("wa-xlate"))) {
        outer = p;
        p = p.parentElement;
      }
      if (outer) outer.before(mark);
      else if (off > 0 && off < c.length) {
        c.splitText(off);
        c.parentNode.insertBefore(mark, c.nextSibling);
      } else if (off === 0) c.parentNode.insertBefore(mark, c);
      else c.parentNode.insertBefore(mark, c.nextSibling);
    } else {
      c.insertBefore(mark, c.childNodes[off] || null);
    }
    // 锚点统一提升为兄弟（不嵌套）：同位置后插入的锚点若落到已有锚点内部（起点文本偏移
    // 或包裹 mark 边界导致的嵌套），移到最外层锚点之后，保证图标水平排开可计算
    let par = mark.parentElement;
    while (par && par.classList && (par.classList.contains("wa-xlate-anchor") || par.classList.contains("wa-note-anchor") || par.classList.contains("wa-anchor"))) {
      par.parentNode.insertBefore(mark, par.nextSibling);
      par = mark.parentElement;
    }
    // 同位置多个零宽锚点（翻译+注释+对话等）图标会重叠：按插入点已存在的兄弟锚点数量，
    // 图标向右逐个排开 15px（--icon-dx 走 transform，锚点本身零宽不占文本布局）
    let n = 0;
    let prev = mark.previousSibling;
    while (prev && prev.nodeType === 1 && prev.classList && (prev.classList.contains("wa-xlate-anchor") || prev.classList.contains("wa-note-anchor") || prev.classList.contains("wa-anchor"))) {
      n++;
      prev = prev.previousSibling;
    }
    if (n > 0) mark.style.setProperty("--icon-dx", `${15 * n}px`);
    positionAnchorIcon(mark);
  }
  // 图标定位到「选中内容右上角」：fixed 相对视口（--icon-left/--icon-top），参照 = 包裹 mark
  // （翻译 .wa-xlate / 注释 .wa-hl）的包围盒右上角外侧；highlight 引擎无包裹 mark 时回退锚点自身。
  // 滚动/缩放时坐标变化，由 relayoutAnchorIcons 重新计算（scroll/resize 监听）
  function positionAnchorIcon(mark) {
    // 锚点与包裹 mark 是兄弟（插在其前）：向后跳过其他锚点找包裹（.wa-xlate/.wa-hl）；
    // highlight 引擎无包裹 mark 时回退锚点自身
    let wrap = mark.nextElementSibling;
    while (wrap && wrap.classList && (wrap.classList.contains("wa-xlate-anchor") || wrap.classList.contains("wa-note-anchor") || wrap.classList.contains("wa-anchor"))) {
      wrap = wrap.nextElementSibling;
    }
    if (!wrap || !wrap.classList || !(wrap.classList.contains("wa-xlate") || wrap.classList.contains("wa-hl"))) {
      wrap = mark.closest(".wa-xlate, .wa-hl") || mark;
    }
    let r;
    try {
      r = wrap.getBoundingClientRect();
    } catch (e) {
      return;
    }
    if (!r || (!r.width && !r.height)) return;
    mark.style.setProperty("--icon-left", `${Math.round(r.right + 4)}px`);
    mark.style.setProperty("--icon-top", `${Math.round(r.top - 15)}px`); // 12px 图标，底边在选区顶上方 3px
  }
  function relayoutAnchorIcons() {
    for (const m of document.querySelectorAll(".wa-xlate-anchor, .wa-note-anchor")) positionAnchorIcon(m);
  }
  // 创建锚点：选中起点插 💬 标记 + 持久化条目（messages 空，打开对话后填充）。
  // 注意存储完整选中文本（range.toString()，勿用已截断的 selText——刷新恢复时 TextQuote 匹配需要原文）
  function createAnchorForRange(range, selText) {
    const mark = el("mark", "wa-anchor");
    const id = uid("ac_");
    const ctx = contextAround(range);
    mark.dataset.waAnchor = id;
    mark.title = "对话标记（点击继续对话）";
    insertAnchorMarkAt(range, mark);
    const convs = getAnchorConvos();
    convs.push({
      id,
      url: location.href,
      text: normalizeText(range.toString() || selText || ""),
      before: ctx.before,
      after: ctx.after,
      title: "",
      messages: [],
      ts: Date.now(),
      updatedAt: Date.now(),
    });
    saveAnchorConvos(convs);
    return id;
  }
  function deleteAnchorConv(id) {
    const convs = getAnchorConvos();
    const idx = convs.findIndex((a) => a.id === id && isAnnForThisPage(a));
    if (idx === -1) return false;
    for (const m of Array.from(document.querySelectorAll(`mark[data-wa-anchor="${CSS.escape(id)}"]`))) {
      const parent = m.parentNode;
      m.remove();
      if (parent) parent.normalize(); // 合并可能拆分的相邻文本节点
    }
    convs.splice(idx, 1);
    saveAnchorConvos(convs);
    // 删除的是当前打开的对话：置空引用后关闭（closeInlineChat 的保存逻辑会跳过）
    if (inlineAnchor === id) {
      inlineAnchor = null;
      closeInlineChat();
    }
    return true;
  }
  // 恢复渲染（幂等：已渲染跳过；定位失败/段落已有锚点则跳过）
  function renderAnchorConvos() {
    const convs = getAnchorConvos().filter(isAnnForThisPage);
    if (!convs.length) return 0;
    const runs = buildTextRuns();
    let rendered = 0;
    for (const a of convs) {
      if (document.querySelector(`mark[data-wa-anchor="${CSS.escape(a.id)}"]`)) {
        rendered++;
        continue;
      }
      const range = locateQuote({ text: a.text, before: a.before, after: a.after }, runs);
      if (!range) continue;
      if (anchorInRange(range)) continue;
      const mark = el("mark", "wa-anchor");
      mark.dataset.waAnchor = a.id;
      mark.title = a.title ? `${a.title}（点击继续对话）` : "对话标记（点击继续对话）";
      insertAnchorMarkAt(range, mark);
      rendered++;
    }
    return rendered;
  }
  // 统一消息模型：兼容主会话富结构消息与旧 inline 的 OpenAI assistant/tool 展开格式。
  // system 与旧环境提醒只属于请求投影，不写入 canonical transcript。
  function isLegacyInlineEnvironmentMessage(message) {
    if (!message || message.role !== "user") return false;
    const content = String(message.content || "");
    return content.startsWith("<system-reminder>用户选中了以下内容（环境状态提示，非问题）：") ||
      content.startsWith("<system-reminder>用户在本页有以下高亮标注（环境状态提示，非用户消息，供参考）：");
  }
  function normalizeAgentMessages(msgs) {
    const out = [];
    const toolOwners = new Map();
    for (const m of msgs) {
      if (!m || typeof m !== "object") continue;
      if (m.role === "system") continue;
      if (isLegacyInlineEnvironmentMessage(m)) continue;
      if (m.role === "user") {
        out.push({
          id: m.id || uid("m_"),
          role: "user",
          content: m.content || "",
          ...(m.steer ? { steer: true } : {}),
          ts: m.ts || Date.now(),
        });
        continue;
      }
      if (m.role === "assistant") {
        const sourceCalls = Array.isArray(m.toolCalls) ? m.toolCalls : (m.tool_calls || []).map((t) => ({
          id: t.id,
          name: t.function && t.function.name,
          arguments: t.function && t.function.arguments,
          result: "",
        }));
        const toolCalls = sourceCalls.map((tc) => ({
          id: tc.id || uid("tc_"),
          name: tc.name || "",
          arguments: tc.arguments || "{}",
          result: tc.result == null ? "" : tc.result,
        }));
        const assistant = {
          id: m.id || uid("m_"),
          role: "assistant",
          content: m.content || "",
          reasoning: m.reasoning || "",
          toolCalls,
          ts: m.ts || Date.now(),
        };
        out.push(assistant);
        for (const tc of toolCalls) toolOwners.set(tc.id, tc);
        continue;
      }
      if (m.role === "tool") {
        const tc = toolOwners.get(m.tool_call_id);
        // 数组 content（截图多模态等）转 text + [图片]，避免大图 base64 撑爆 localStorage。
        if (tc) tc.result = contentToText(m.content);
        continue;
      }
      if (m.role === "summary") {
        out.push({
          id: m.id || uid("m_"),
          role: "summary",
          content: m.content || "",
          ts: m.ts || Date.now(),
        });
      }
    }
    return out;
  }
  // 同步当前 inline 对话到锚点（每次消息变化后调用；空对话 = 打开后未发言，删除锚点）
  function syncInlineSession(anchorId, session) {
    if (!anchorId || !session) return;
    const convs = getAnchorConvos();
    const ac = convs.find((a) => a.id === anchorId);
    if (!ac) return;
    const msgs = normalizeAgentMessages(session.messages);
    if (!msgs.length) {
      convs.splice(convs.indexOf(ac), 1);
      saveAnchorConvos(convs);
      for (const m of document.querySelectorAll(`mark[data-wa-anchor="${CSS.escape(anchorId)}"]`)) m.remove();
      return;
    }
    ac.messages = msgs;
    if (session.contextSummary) ac.contextSummary = { ...session.contextSummary };
    else delete ac.contextSummary;
    if (session.stats) ac.stats = { ...session.stats };
    ac.updatedAt = Date.now();
    if (!ac.title) {
      const fu = msgs.find((m) => m.role === "user");
      if (fu) ac.title = fu.content.slice(0, 20);
    }
    saveAnchorConvos(convs);
  }
  function syncInlineAnchor() {
    syncInlineSession(inlineAnchor, inlineSession);
  }
  // 打开锚点对话：恢复历史 + 绑定；已在打开状态则聚焦输入框。
  // 卡片定位在「继续对话」锚点标记附近（相对位置，见 openInlineChat 的 anchorRect 分支）
  function openAnchorConversation(id) {
    const c = document.getElementById("wa-inline-chat");
    if (c && inlineAnchor === id && c.style.display !== "none") {
      const input = c.querySelector(".wa-inline-input");
      if (input) input.focus();
      return;
    }
    if (inlineAnchor && inlineAnchor !== id) closeInlineChat(); // 切换对话：先保存并关闭当前
    // 定位基准：锚点标记（💬 图标）的视口位置
    let anchorRect = null;
    try {
      const mark = document.querySelector(`mark[data-wa-anchor="${CSS.escape(id)}"]`);
      if (mark) anchorRect = mark.getBoundingClientRect();
    } catch (e) {}
    openInlineChat(null, id, anchorRect);
  }
  // hover 锚点浮条：继续对话 / 删除对话（复用 wa-hl-acts 容器，与高亮浮条互斥显隐）
  function showAnchorActs(mark) {
    const id = mark.dataset.waAnchor;
    const ac = getAnchorConvById(id);
    if (!ac) return;
    if (hlActsTimer) clearTimeout(hlActsTimer);
    const bar = getHlActs();
    bar.innerHTML = "";
    const btnCont = el("button");
    btnCont.innerHTML = svgIcon("chat") + "<span>继续对话</span>";
    btnCont.title = `「${truncateText(ac.text, 40)}」`;
    btnCont.addEventListener("click", () => {
      hideHlActs();
      openAnchorConversation(id);
    });
    const btnDel = el("button", "wa-hl-del");
    btnDel.innerHTML = svgIcon("trash") + "<span>删除对话</span>";
    btnDel.title = "删除该段落的对话标记与全部记录";
    btnDel.addEventListener("click", () => {
      openConfirm("确认删除该段落的对话标记与全部记录？", () => {
        deleteAnchorConv(id);
        hideHlActs();
      }, "确认删除");
    });
    bar.append(btnCont, btnDel);
    hlActsMark = mark;
    // 先显示再定位（offsetWidth/Height 真实）：居中于标记、上方优先、放不下翻转、clamp 视口
    bar.style.display = "flex";
    positionFloat(bar, mark.getBoundingClientRect(), { gap: 3 });
  }
  // 注释气泡（单例）：点击带注释的 mark 弹出，fixed 定位 clamp 视口内；
  // 记录绑定 mark，页面滚动时重新定位（mark 离开视口/被移除则隐藏）
  let bubbleMark = null;
  function hideAnnBubble() {
    const b = document.getElementById("wa-ann-bubble");
    if (b) b.style.display = "none";
    bubbleMark = null;
  }
  // 注释气泡延迟关闭（移出 mark/气泡 200ms 后隐藏；进入气泡内部时清除，与翻译气泡一致）
  let annBubbleTimer = null;
  function scheduleHideAnnBubble() {
    if (annBubbleTimer) clearTimeout(annBubbleTimer);
    annBubbleTimer = setTimeout(hideAnnBubble, 200);
  }
  function positionBubbleAt(bubble, mark) {
    // 居中于标记、上方优先、放不下翻转下方、统一 clamp 视口
    positionFloat(bubble, mark.getBoundingClientRect(), { gap: 8 });
  }
  function showBubbleForMark(mark, ev) {
    const id = mark.dataset.waHl;
    if (!id) return;
    const ann = getAnnotations().find((a) => a.id === id);
    if (!ann || !ann.note) return; // 纯高亮无注释：不弹气泡（hover 浮条提供加注释/删除）
    const bubble = getAnnBubble();
    bubble.innerHTML = "";
    const head = el("div", "wa-ann-bubble-head");
    const tag = el("span");
    tag.innerHTML = svgIcon("messageSquare") + ` 注释（${ann.color}）`;
    const headBtns = el("div");
    headBtns.style.display = "flex";
    headBtns.style.gap = "8px";
    const editBtn = el("button", "wa-ann-bubble-edit");
    editBtn.innerHTML = svgIcon("edit") + "<span>编辑</span>";
    editBtn.addEventListener("click", () => {
      openNoteDialog({ mode: "edit", ann });
      hideAnnBubble();
    });
    const del = el("button", "wa-ann-bubble-del");
    del.innerHTML = svgIcon("trash") + "<span>删除</span>";
    del.addEventListener("click", () => {
      openConfirm("确认删除这条注释（含高亮）？", () => {
        deleteAnnotationById(id);
        hideAnnBubble();
      }, "确认删除");
    });
    headBtns.append(editBtn, del);
    head.append(tag, headBtns);
    const note = el("div", "wa-ann-bubble-note");
    note.textContent = ann.note;
    const quote = el("div", "wa-ann-bubble-quote");
    quote.textContent = `「${truncateText(ann.text, 60)}」`;
    bubble.append(head, note, quote);
    bubbleMark = mark;
    bubble.style.display = "block"; // 先显示再定位（offsetWidth/Height 真实）
    positionBubbleAt(bubble, mark);
    if (ev) ev.stopPropagation();
  }
  function getAnnBubble() {
    let b = document.getElementById("wa-ann-bubble");
    if (!b) {
      b = el("div");
      b.id = "wa-ann-bubble";
      b.className = "wa-ann-bubble";
      b.style.display = "none";
      // 挂 root 内：继承 #webassist-root 的 CSS 变量（挂在 body 上 var(--pc-bg) 等会解析失败导致透明）
      const host = document.getElementById("webassist-root") || document.body;
      host.appendChild(b);
    }
    return b;
  }
  // 注释输入弹窗（新建标注 / 编辑已有标注共用）
  // noteTarget: {mode:'new', sel} 新建（sel 为页面选中快照）| {mode:'edit', ann} 编辑已有标注
  let noteColor = "yellow"; // 注释弹窗当前选中色（新建时取设置默认注释色）
  let noteTarget = null;
  function openNoteDialog(target) {
    const ov = document.getElementById("wa-note-dialog");
    if (!ov) return;
    noteTarget = target;
    const isEdit = target.mode === "edit";
    const ann = isEdit ? target.ann : null;
    const sel = isEdit ? null : target.sel;
    // 新建取设置默认注释色（默认柔蓝）；编辑保留原色
    const defaultNoteColor = WA_HL_ORDER.includes(chatSettings.noteColor) ? chatSettings.noteColor : "blue";
    noteColor = ann ? ann.color || defaultNoteColor : defaultNoteColor;
    const title = ov.querySelector(".pc-settings-title");
    if (title) title.textContent = isEdit && ann.note ? "编辑注释" : "添加注释";
    const quote = document.getElementById("wa-note-quote");
    if (quote) quote.textContent = `引用：「${truncateText((ann ? ann.text : sel.text) || "", 80)}」`;
    const ta = document.getElementById("wa-note-text");
    if (ta) ta.value = ann ? ann.note || "" : "";
    const swatches = document.getElementById("wa-note-swatches");
    if (swatches) {
      for (const s of swatches.children) s.classList.toggle("pc-active", s.dataset.color === noteColor);
    }
    prepOverlayOpen(ov);
    ov.classList.add("pc-open");
    if (ta) setTimeout(() => ta.focus(), 0);
  }
  function closeNoteDialog() {
    const ov = document.getElementById("wa-note-dialog");
    if (ov) animateOverlayClose(ov);
  }
  // 保存注释弹窗：按模式分发（新建 addAnnotationFromRange / 编辑 updateAnnotationById）
  function saveNoteDialog() {
    const ta = document.getElementById("wa-note-text");
    const note = ta ? ta.value.trim() : "";
    if (!note) {
      notify("注释内容不能为空", "warn");
      return;
    }
    const t = noteTarget;
    if (!t) {
      closeNoteDialog();
      return;
    }
    let r;
    if (t.mode === "edit") {
      r = updateAnnotationById(t.ann.id, { note, color: noteColor })
        ? { ok: true, message: "已更新注释" }
        : { ok: false, error: "标注不存在或已变化" };
    } else {
      const sel = t.sel;
      if (!sel || !sel.range) {
        notify("选中已失效，请重新选中文本", "warn");
        closeNoteDialog();
        return;
      }
      r = addAnnotationFromRange(sel.range, { type: "note", color: noteColor, note });
    }
    closeNoteDialog();
    if (r.ok) notify(`✅ ${r.message}`, "success");
    else notify(r.error, "error");
  }
  // ---------- 选区上下文浮条：选中文本后在选区附近浮现（高亮/注释），替代面板内按钮 ----------
  function getSelBar() {
    let b = document.getElementById("wa-sel-bar");
    if (!b) {
      b = el("div");
      b.id = "wa-sel-bar";
      b.className = "wa-sel-bar";
      b.style.display = "none";
      const btnHl = el("button");
      btnHl.innerHTML = svgIcon("highlight") + "<span>高亮</span>";
      btnHl.title = "用配置的高亮颜色高亮选中文本（颜色可在设置中修改）";
      btnHl.addEventListener("click", () => runSelectionAction("highlight"));
      const btnNote = el("button");
      btnNote.innerHTML = svgIcon("messageSquare") + "<span>注释</span>";
      btnNote.title = "高亮并添加注释";
      btnNote.addEventListener("click", () => runSelectionAction("note"));
      const btnXlate = el("button");
      btnXlate.innerHTML = svgIcon("globe") + "<span>翻译</span>";
      btnXlate.title = "翻译选中文本并解释含义（必要时联网验证，按域名持久化）";
      btnXlate.addEventListener("click", () => runSelectionAction("translate"));
      const btnAsk = el("button");
      btnAsk.innerHTML = svgIcon("chat") + "<span>问 Agent</span>";
      btnAsk.title = "基于选中内容对话（inline），并留下段落标记，之后 hover 可继续对话";
      btnAsk.addEventListener("click", () => {
        const sel = getEffectiveSelection();
        if (!sel) {
          notify("请先在页面上选中文本", "warn");
          return;
        }
        hideSelBar();
        // 同一段落已有对话锚点：复用（打开已有对话），不重复标记
        if (sel.range) {
          const existing = anchorInRange(sel.range);
          if (existing) {
            notify("该段落已有对话标记，已为你打开", "info");
            openAnchorConversation(existing.dataset.waAnchor);
            clearSelectionState();
            return;
          }
          const id = createAnchorForRange(sel.range, sel.text);
          openInlineChat(sel, id);
          clearSelectionState();
          return;
        }
        openInlineChat(sel); // 无 range 快照（选区已失效）：直接对话，不建锚点
        clearSelectionState();
      });
      const btnTTS = el("button");
      btnTTS.id = "wa-sel-tts";
      btnTTS.style.display = "none"; // 按 server tts 能力显隐（refreshSelBarTtsBtn）
      btnTTS.innerHTML = svgIcon("volume") + "<span>朗读</span>";
      btnTTS.title = "朗读选中文本（经本地 server 的 tts 能力，edge-tts 免费语音）";
      btnTTS.addEventListener("click", () => {
        const sel = getEffectiveSelection();
        if (!sel) {
          notify("请先在页面上选中文本", "warn");
          return;
        }
        hideSelBar();
        ttsToSpeech(sel.text, "")
          .then(() => notify("已开始朗读", "success"))
          .catch((e) => notify("朗读失败: " + e.message, "error"));
      });
      b.append(btnHl, btnNote, btnXlate, btnAsk, btnTTS);
      // 挂 root 内：继承 #webassist-root 的 CSS 变量（挂 body 上 var(--pc-bg) 解析失败导致背景透明）
      const host = document.getElementById("webassist-root") || document.body;
      host.appendChild(b);
    }
    return b;
  }
  // 朗读按钮按 server tts 能力显隐（与 agent tts 工具注入逻辑一致：配置了才显示）；server 状态变化/浮条显示前调用
  function refreshSelBarTtsBtn() {
    const btn = document.getElementById("wa-sel-tts");
    if (!btn) return;
    const on = !!(serverStatus && serverStatus.connected && serverStatus.capabilities.includes("tts"));
    btn.style.display = on ? "" : "none";
  }
  function hideSelBar() {
    const b = document.getElementById("wa-sel-bar");
    if (b) b.style.display = "none";
  }
  // 浮条定位：综合「选中文本 + 鼠标最后位置」，出现在两者附近、可视区内。
  // 首选锚点＝鼠标所在文本行（caretRangeFromPoint）：浮条精确悬浮在鼠标松手字符的上方/下方，
  // 长选区/多行选区时不再贴包围盒远端边缘（实际测试：贴左/右 1/3 边缘远离鼠标，反直觉）。
  // caret 不可用 / 落在脚本 UI 内 / 距选区过远时回退三分+二分（左/右 1/3 贴边、中间居中）。
  // 鼠标不可用 / 在视口外时回退选区右上角。
  let lastMousePos = null;
  function lineRectAtMouse(m, selRect) {
    const doc = document;
    let range = null;
    if (doc.caretRangeFromPoint) {
      range = doc.caretRangeFromPoint(m.x, m.y);
    } else if (doc.caretPositionFromPoint) {
      const pos = doc.caretPositionFromPoint(m.x, m.y);
      if (pos && pos.offsetNode) {
        try {
          range = doc.createRange();
          range.setStart(pos.offsetNode, pos.offset);
          range.collapse(true);
        } catch (e) {}
      }
    }
    if (!range) return null;
    let r;
    try {
      r = range.getBoundingClientRect();
    } catch (e) {
      return null;
    }
    if (!r || !isFinite(r.left) || !isFinite(r.top)) return null;
    // 保护：caret 落在脚本自身 UI 内（如浮条按钮上）→ 不用
    const node = range.startContainer;
    const elNode = node && node.nodeType === 3 ? node.parentElement : node;
    if (elNode && elNode.closest && elNode.closest("#webassist-root")) return null;
    // 距选区过远（鼠标在选区外空白处）→ 回退：垂直限选区上下 2 行、水平限左右 200px
    const lh = 24;
    if (r.top < selRect.top - lh * 2 || r.top > selRect.bottom + lh * 2) return null;
    if (r.left < selRect.left - 200 || r.left > selRect.right + 200) return null;
    // 垂直：鼠标在选区上半 → 浮条在 caret 上方；下半 → 下方（caret 零宽 rect，rTop=rBottom=鼠标行）
    const my = (m.y - selRect.top) / (selRect.height || 1);
    return { rect: r, opts: { gap: 6, side: "right", prefer: my >= 0.5 ? "down" : "up" } };
  }
  function selBarAnchor(rect) {
    const base = { gap: 6, side: "right" };
    const m = lastMousePos;
    if (!m || m.x < 0 || m.y < 0 || m.x > window.innerWidth || m.y > window.innerHeight) {
      return { rect, opts: base };
    }
    // 首选：鼠标所在文本行（悬浮在松手位置附近）
    const line = lineRectAtMouse(m, rect);
    if (line) return line;
    // 回退：水平三分（左/右 1/3 贴边、中间居中）+ 垂直二分
    const opts = { gap: 6 };
    const mx = (m.x - rect.left) / (rect.width || 1);
    if (mx < 1 / 3) opts.side = "left";
    else if (mx > 2 / 3) opts.side = "right";
    else opts.side = "center"; // positionFloat 非 left/right 走水平居中分支
    const my = (m.y - rect.top) / (rect.height || 1);
    opts.prefer = my >= 0.5 ? "down" : "up";
    return { rect, opts };
  }
  // 显示/定位选区浮条：基于实时选区（非 collapsed、非自身 UI 内），综合选区与鼠标位置定位。
  // 滚动/缩放时重新调用（选区视口坐标随滚动变化）→ 浮条跟随选中内容，而非固定不动的 fixed。
  function updateSelBar() {
    const bar = getSelBar();
    if (selSelecting) {
      // 鼠标按下选择中：不弹出（选择结束 mouseup 后才刷新显示）
      bar.style.display = "none";
      return;
    }
    if (hostTakesSelection()) {
      // 宿主站点已接管选中交互（设置中让位）：隐藏本脚本选区操作条，改用快捷键触发
      bar.style.display = "none";
      return;
    }
    const s = window.getSelection();
    if (!s || s.isCollapsed || !s.rangeCount) {
      bar.style.display = "none";
      return;
    }
    const text = String(s.toString() || "").replace(/\s+/g, " ").trim();
    if (!text) {
      bar.style.display = "none";
      return;
    }
    let node = s.anchorNode;
    if (node && node.nodeType === 3) node = node.parentElement;
    if (node && node.closest && node.closest("#webassist-root")) {
      bar.style.display = "none";
      return;
    }
    // 选区整体包围盒：优先以鼠标所在文本行为锚（悬浮松手位置附近），回退贴边缘（见 selBarAnchor）
    let rect;
    try {
      rect = s.getRangeAt(0).getBoundingClientRect();
    } catch (e) {
      bar.style.display = "none";
      return;
    }
    if (!rect || (!rect.width && !rect.height)) {
      bar.style.display = "none";
      return;
    }
    refreshSelBarTtsBtn(); // 朗读按钮按 server tts 能力显隐
    bar.style.display = "flex"; // 先显示再定位（offsetWidth/Height 真实）
    const { rect: anchorRect, opts } = selBarAnchor(rect);
    positionFloat(bar, anchorRect, opts);
  }
  // ---------- 标注 hover 浮条：悬停 mark 时浮现（编辑/加注释/删除），点击气泡查看 ----------
  let hlActsMark = null;
  let hlActsTimer = null;
  function getHlActs() {
    let b = document.getElementById("wa-hl-acts");
    if (!b) {
      b = el("div");
      b.id = "wa-hl-acts";
      b.className = "wa-hl-acts";
      b.style.display = "none";
      // 挂 root 内：继承 #webassist-root 的 CSS 变量（挂 body 上 var(--pc-bg) 解析失败导致背景透明）
      const host = document.getElementById("webassist-root") || document.body;
      host.appendChild(b);
    }
    return b;
  }
  function hideHlActs() {
    const b = document.getElementById("wa-hl-acts");
    if (b) b.style.display = "none";
    hlActsMark = null;
  }
  function scheduleHideHlActs() {
    if (hlActsTimer) clearTimeout(hlActsTimer);
    hlActsTimer = setTimeout(hideHlActs, 200);
  }
  function showHlActs(mark) {
    const id = mark.dataset.waHl;
    if (!id) return;
    const ann = getAnnotations().find((a) => a.id === id);
    if (!ann) return;
    if (hlActsTimer) clearTimeout(hlActsTimer);
    const bar = getHlActs();
    bar.innerHTML = "";
    const hasNote = !!ann.note;
    // 换色按钮：点击循环到下一色，即时刷新（mark 引擎改 className / highlight 引擎换 Highlight 集合）
    const btnColor = el("button");
    btnColor.innerHTML = svgIcon("highlight") + "<span>换色</span>";
    btnColor.title = "切换高亮颜色（点击循环）";
    btnColor.addEventListener("click", () => {
      const cur = WA_HL_ORDER.indexOf(ann.color);
      const next = WA_HL_ORDER[(cur + 1) % WA_HL_ORDER.length];
      if (updateAnnotationById(id, { color: next })) {
        hideHlActs();
        showHlActs(mark); // 刷新浮条 + 标注视觉即时生效
      }
    });
    const btnNote = el("button");
    btnNote.innerHTML = svgIcon("messageSquare") + `<span>${hasNote ? "编辑注释" : "加注释"}</span>`;
    btnNote.addEventListener("click", () => {
      openNoteDialog({ mode: "edit", ann });
      hideHlActs();
    });
    const btnDel = el("button", "wa-hl-del");
    btnDel.innerHTML = svgIcon("trash") + "<span>删除</span>";
    btnDel.addEventListener("click", () => {
      openConfirm("确认删除这条标注（含高亮与注释）？", () => {
        deleteAnnotationById(id);
        hideHlActs();
        hideAnnBubble();
      }, "确认删除");
    });
    bar.append(btnColor, btnNote, btnDel);
    hlActsMark = mark;
    // 先显示再定位（offsetWidth/Height 真实）：居中于标记、上方优先、放不下翻转、clamp 视口
    bar.style.display = "flex";
    positionFloat(bar, mark.getBoundingClientRect(), { gap: 3 });
  }
  // ---------- F2.5. 翻译（选中文本翻译 + 释义 + 可选联网验证，持久化） ----------
  // 选区浮条「🌐 翻译」：LLM 智能翻译并解释选中文本——中文给释义，非中文译成中文并释义；
  // 专业术语/缩略语/生僻词不确定时自动用 web_search 验证。结果按域名持久化（localStorage），
  // 选区起点留 🌐 标记，hover 可查看/重译/删除，刷新自动恢复。翻译卡片简洁可拖拽。
  const LS_TRANSLATIONS = "wa_translations";
  const MAX_TRANSLATIONS = 50;
  const TRANSLATE_PROMPT = `你是嵌入在网页里的翻译助手。用户选中了一段文本，请翻译并解释它，让用户完全理解其含义。
规则：
- 直接作答，不要展开思考过程，简短直接。
- 中文文本：直接解释含义（字面义、语境义、引申义）。
- 非中文文本：先给出准确通顺的中文译文，再给出中文释义。
- 专业术语、缩略语、专有名词、生僻词：若对其标准译法或含义不确定，先用 web_search 搜索验证后再作答，不要编造。
- 能准确回答时不要搜索，直接作答。
输出严格按以下结构，保持简洁（释义 1-3 句即可，不要展开）：
译文：<译文；中文文本可省略此段直接进入释义>
释义：<简洁的含义说明>
来源：<仅当用了 web_search 时列出参考来源，否则省略>`;
  const TRANSLATE_TOOLS = TOOL_DEFS_BASE.filter((d) => d.function.name === "web_search");
  function getTranslations() {
    try {
      const a = JSON.parse(localStorage.getItem(LS_TRANSLATIONS) || "[]");
      return Array.isArray(a) ? a : [];
    } catch (e) {
      return [];
    }
  }
  function saveTranslations(arr) {
    try {
      localStorage.setItem(LS_TRANSLATIONS, JSON.stringify(arr.slice(-MAX_TRANSLATIONS)));
    } catch (e) {
      console.log(`saveTranslations err: ${e.message}`);
    }
  }
  // 翻译循环：最多 3 轮（LLM 输出 + 最多 2 次 web_search 工具轮），返回最终翻译文本
  async function runTranslation(text, signal, onPhase) {
    const msgs = [
      { role: "system", content: TRANSLATE_PROMPT },
      { role: "user", content: `选中文本：\n「${text}」` },
    ];
    let finalText = "";
    for (let iter = 0; iter < 3; iter++) {
      if (onPhase) onPhase(iter === 0 ? "正在连接模型…" : "正在生成翻译…");
      const deltas = { content: "", toolCalls: {} };
      await streamCompletion(
        msgs,
        (delta) => {
          if (delta.content) deltas.content += delta.content;
          if (delta.tool_calls) {
            for (const tc of delta.tool_calls) {
              const i = tc.index || 0;
              deltas.toolCalls[i] = deltas.toolCalls[i] || { id: tc.id, name: "", arguments: "" };
              if (tc.id) deltas.toolCalls[i].id = tc.id;
              if (tc.function && tc.function.name) deltas.toolCalls[i].name += tc.function.name;
              if (tc.function && tc.function.arguments) deltas.toolCalls[i].arguments += tc.function.arguments;
            }
          }
        },
        signal,
        { tools: TRANSLATE_TOOLS, maxRetries: 1, model: (chatSettings.xlateModel || "").trim() || undefined }
      );
      const toolCalls = Object.values(deltas.toolCalls);
      if (!toolCalls.length) {
        finalText = deltas.content || "";
        break;
      }
      if (onPhase) onPhase("正在联网核对…");
      msgs.push({
        role: "assistant",
        content: deltas.content || null,
        tool_calls: toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: tc.arguments },
        })),
      });
      for (const tc of toolCalls) {
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
        let args = {};
        try {
          args = JSON.parse(tc.arguments || "{}");
        } catch (e) {
          args = { error: "invalid_json_arguments", raw: tc.arguments };
        }
        let result;
        const impl = findToolImpl(tc.name);
        if (!impl) result = { ok: false, error: `未知工具: ${tc.name}` };
        else {
          try {
            result = await withToolTimeout(impl(args), tc.name, signal);
          } catch (e) {
            result = { ok: false, error: `工具执行异常: ${e.message}` };
          }
        }
        msgs.push({ role: "tool", tool_call_id: tc.id, content: toolResultString(result) });
      }
    }
    if (onPhase) onPhase("翻译完成");
    return finalText;
  }
  // 解析 LLM 翻译结果三段式（译文/释义/来源），支持 markdown 加粗前缀；未按三段式时全文作释义兜底
  function parseXlateResult(result) {
    const r = { translation: "", definition: "", sources: "" };
    const text = String(result || "");
    if (!text.trim()) return r;
    let cur = null;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      let m;
      if ((m = /^\*{0,2}译文[:：]\s*(.*)$/.exec(line))) {
        cur = "translation";
        if (m[1]) r.translation += m[1] + "\n";
      } else if ((m = /^\*{0,2}释义[:：]\s*(.*)$/.exec(line))) {
        cur = "definition";
        if (m[1]) r.definition += m[1] + "\n";
      } else if ((m = /^\*{0,2}来源[:：]\s*(.*)$/.exec(line))) {
        cur = "sources";
        if (m[1]) r.sources += m[1] + "\n";
      } else if (cur) {
        r[cur] += line + "\n";
      }
    }
    r.translation = r.translation.trim();
    r.definition = r.definition.trim();
    r.sources = r.sources.trim();
    if (!r.translation && !r.definition && !r.sources) r.definition = text.trim();
    return r;
  }
  function xlateStatusEl(text) {
    const s = el("div", "wa-xlate-status");
    const sp = el("span", "wa-xlate-spinner");
    const t = el("span");
    t.textContent = text;
    s.append(sp, t);
    return s;
  }
  function makeXlateSection(label, content) {
    const sec = el("div", "wa-xlate-sec");
    const lab = el("div", "wa-xlate-label");
    lab.textContent = label;
    const cont = el("div", "wa-xlate-body-html");
    cont.innerHTML = renderMarkdown(content);
    sec.append(lab, cont);
    return sec;
  }
  function renderXlateBody(body, t) {
    body.innerHTML = "";
    const src = el("div", "wa-xlate-src");
    src.textContent = `「${t.text}」`;
    body.appendChild(src);
    const secs = parseXlateResult(t.result);
    if (secs.translation) body.appendChild(makeXlateSection("译文", secs.translation));
    if (secs.definition) body.appendChild(makeXlateSection("释义", secs.definition));
    if (secs.sources) body.appendChild(makeXlateSection("来源", secs.sources));
  }
  function getXlateCard() {
    let c = document.getElementById("wa-xlate-card");
    if (!c) {
      c = el("div");
      c.id = "wa-xlate-card";
      c.className = "wa-xlate-card";
      c.style.display = "none";
      c.innerHTML = `<div class="wa-xlate-head"><span class="wa-xlate-title">${svgIcon("globe")}<span>翻译</span></span>
        <span class="wa-xlate-head-actions">
          <button class="wa-xlate-rex" title="重新翻译">${svgIcon("refresh")}</button>
          <button class="wa-xlate-close" title="关闭">${svgIcon("x")}</button>
        </span></div>
        <div class="wa-xlate-body" id="wa-xlate-body"></div>`;
      const host = document.getElementById("webassist-root") || document.body;
      host.appendChild(c);
      c.querySelector(".wa-xlate-close").addEventListener("click", hideXlateCard);
      c.querySelector(".wa-xlate-rex").addEventListener("click", () => {
        if (currentXlateId) reTranslate(currentXlateId);
      });
      makeXlateDraggable(c);
      makeXlateResizable(c); // 右下角 resize 手柄
    }
    return c;
  }
  let currentXlateId = null;
  let xlateAbort = null;
  function hideXlateCard() {
    // 关闭不中断翻译：后台继续（用户「马上关闭/清选区」也能在完成后得到标记），
    // 新翻译开始时 openXlateCard/reTranslate 会 abort 上一次的后台翻译
    const c = document.getElementById("wa-xlate-card");
    if (c) c.style.display = "none";
    currentXlateId = null;
  }
  // 打开翻译卡片：anchorId 为已有条目（hover 标记/重复选中复用，不重复翻译）；null 则请求新翻译
  function openXlateCard(sel, anchorId) {
    const c = getXlateCard();
    const body = document.getElementById("wa-xlate-body");
    if (anchorId) {
      const t = getTranslations().find((x) => x.id === anchorId && isAnnForThisPage(x));
      if (t) {
        currentXlateId = anchorId;
        renderXlateBody(body, t);
        c.style.display = "flex";
        if (!c.style.left) {
          // 从未定位过：右下角默认位置（拖拽过则保持位置）
          c.style.left = Math.max(8, window.innerWidth - 340 - 24) + "px";
          c.style.top = Math.max(8, window.innerHeight - 200 - 90) + "px";
        }
        return;
      }
    }
    // 优先用 range 的完整原文（sel.text 已截断到 500）；超长时截断保护
    const rawText = sel && sel.range ? String(sel.range.toString() || "").trim() : String((sel && sel.text) || "").trim();
    const text = rawText.length > 3000 ? rawText.slice(0, 3000) + "…(选中过长，已截断)" : rawText;
    if (!text) {
      hideXlateCard();
      return;
    }
    // 同一段落已有翻译标记：复用打开（不重复翻译）
    if (sel.range) {
      const existing = xlateInRange(sel.range);
      if (existing) {
        openXlateCard(null, existing.dataset.waXlate);
        return;
      }
    }
    if (xlateAbort) {
      xlateAbort.abort();
      xlateAbort = null;
    }
    currentXlateId = null;
    c.style.display = "flex";
    let rect = null;
    if (sel.range) {
      try {
        rect = sel.range.getBoundingClientRect();
      } catch (e) {}
    }
    if (rect && (rect.width || rect.height)) positionFloat(c, rect, { gap: 8 });
    else {
      c.style.left = Math.max(8, window.innerWidth - 340 - 24) + "px";
      c.style.top = Math.max(8, window.innerHeight - 200 - 90) + "px";
    }
    body.innerHTML = "";
    body.appendChild(xlateStatusEl("翻译中…"));
    const ctrl = new AbortController();
    xlateAbort = ctrl;
    runTranslation(text, ctrl.signal, (phase) => {
      if (ctrl.signal.aborted) return;
      const st = body.querySelector(".wa-xlate-status");
      if (st && st.lastElementChild) st.lastElementChild.textContent = phase;
    })
      .then((result) => {
        if (ctrl.signal.aborted) return;
        let ctx = { before: "", after: "" };
        if (sel.range) {
          try {
            ctx = contextAround(sel.range);
          } catch (e) {}
        }
        const t = {
          id: uid("tx_"),
          url: location.href,
          text: normalizeText(sel.range ? sel.range.toString() : text),
          before: ctx.before,
          after: ctx.after,
          result,
          ts: Date.now(),
        };
        const arr = getTranslations();
        arr.push(t);
        saveTranslations(arr);
        if (sel.range) {
          try {
            // 翻译标记：包裹文本（下划线）+ 起点锚点（右上角 icon）
            const wr = wrapXlateRange(sel.range, t.id);
            if (wr.ok) insertXlateMarkAt(sel.range, t.id);
          } catch (e) {
            console.log(`[web-assist] 翻译标记插入失败: ${e.message}`);
          }
        }
        currentXlateId = t.id;
        renderXlateBody(body, t);
      })
      .catch((e) => {
        if (ctrl.signal.aborted) return;
        body.innerHTML = "";
        body.appendChild(xlateStatusEl(`翻译失败：${e.message}`));
      });
  }
  // 重新翻译已有条目（更新持久化结果）
  function reTranslate(id) {
    const arr = getTranslations();
    const idx = arr.findIndex((x) => x.id === id && isAnnForThisPage(x));
    if (idx === -1) return;
    const t = arr[idx];
    const c = getXlateCard();
    const body = document.getElementById("wa-xlate-body");
    if (xlateAbort) {
      xlateAbort.abort();
      xlateAbort = null;
    }
    currentXlateId = id;
    c.style.display = "flex";
    body.innerHTML = "";
    body.appendChild(xlateStatusEl("重新翻译中…"));
    const ctrl = new AbortController();
    xlateAbort = ctrl;
    runTranslation(t.text, ctrl.signal, (phase) => {
      if (ctrl.signal.aborted) return;
      const st = body.querySelector(".wa-xlate-status");
      if (st && st.lastElementChild) st.lastElementChild.textContent = phase;
    })
      .then((result) => {
        if (ctrl.signal.aborted) return;
        t.result = result;
        t.ts = Date.now();
        saveTranslations(arr);
        renderXlateBody(body, t);
      })
      .catch((e) => {
        if (ctrl.signal.aborted) return;
        body.innerHTML = "";
        body.appendChild(xlateStatusEl(`翻译失败：${e.message}`));
      });
  }
  // 翻译卡片可拖拽（header 手柄），可视区内自由移动
  function makeXlateDraggable(c) {
    const handle = c.querySelector(".wa-xlate-head");
    if (!handle) return;
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (e.target.closest && e.target.closest("button")) return;
      e.preventDefault();
      const ox = c.offsetLeft;
      const oy = c.offsetTop;
      const sx = e.clientX;
      const sy = e.clientY;
      const cw = c.offsetWidth;
      const ch = c.offsetHeight;
      const onMove = (ev) => {
        c.style.left = clamp(ox + (ev.clientX - sx), 8, Math.max(8, window.innerWidth - cw - 8)) + "px";
        c.style.top = clamp(oy + (ev.clientY - sy), 8, Math.max(8, window.innerHeight - ch - 8)) + "px";
      };
      const onUp = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
    });
  }
  // 翻译卡片可调宽高：右下角手柄拖动（宽 min 280 / max min(600, 视口-16)；高 min 200 / max 视口-16）。
  // 拖动手柄时放开 CSS 的 max-height/max-width（60vh / 视口-32），改由 JS clamp 控制（保证完整可见）
  function makeXlateResizable(c) {
    const handle = el("button", "wa-xlate-resize");
    handle.title = "拖动调整大小";
    c.appendChild(handle);
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      c.style.maxHeight = "none";
      c.style.maxWidth = "none";
      const sw = c.offsetWidth;
      const sh = c.offsetHeight;
      const sx = e.clientX;
      const sy = e.clientY;
      const onMove = (ev) => {
        c.style.width = clamp(sw + (ev.clientX - sx), 280, Math.min(600, Math.max(280, window.innerWidth - 16))) + "px";
        c.style.height = clamp(sh + (ev.clientY - sy), 200, Math.max(200, window.innerHeight - 16)) + "px";
      };
      const removeMask = withDragMask(); // 拖拽遮罩：防止翻译内容含 iframe 时 mouseup 被吞 → 松手仍 resize
      const onUp = () => {
        removeMask();
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
    });
  }
  // 翻译标记：选区起点插 🌐（复用 insertAnchorMarkAt，与高亮 mark 不嵌套）
  function xlateInRange(range) {
    for (const m of document.querySelectorAll("mark.wa-xlate")) {
      try {
        if (range.intersectsNode(m)) return m;
      } catch (e) {}
    }
    return null;
  }
  function insertXlateMarkAt(range, id) {
    // 翻译 icon 锚点（零宽，右上角 globe；同段与注释/其他锚点相邻排开）。包裹 mark 由 wrapXlateRange 单独创建
    const mark = el("mark", "wa-xlate-anchor");
    mark.dataset.waXlate = id;
    mark.title = "翻译（点击查看）";
    insertAnchorMarkAt(range, mark);
  }
  function deleteXlate(id) {
    const arr = getTranslations();
    const idx = arr.findIndex((x) => x.id === id && isAnnForThisPage(x));
    if (idx === -1) return false;
    for (const m of Array.from(document.querySelectorAll(`mark[data-wa-xlate="${CSS.escape(id)}"]`))) {
      const parent = m.parentNode;
      if (m.classList.contains("wa-xlate-anchor")) {
        m.remove(); // 锚点直接删
      } else {
        while (m.firstChild) parent.insertBefore(m.firstChild, m); // 解包包裹 mark，保留文本
        m.remove();
      }
      if (parent) parent.normalize(); // 合并可能拆分的相邻文本节点
    }
    arr.splice(idx, 1);
    saveTranslations(arr);
    if (currentXlateId === id) hideXlateCard();
    return true;
  }
  // 恢复渲染（幂等：已渲染跳过；定位失败/段落已有翻译标记则跳过）
  function renderTranslations() {
    const arr = getTranslations().filter(isAnnForThisPage);
    if (!arr.length) return 0;
    const runs = buildTextRuns();
    let rendered = 0;
    for (const t of arr) {
      // 包裹 mark 需非空（老数据是空 mark 时视为未包裹，补下划线）
      const wrapped = document.querySelector(`mark.wa-xlate[data-wa-xlate="${CSS.escape(t.id)}"]:not(:empty)`);
      const anchor = document.querySelector(`mark.wa-xlate-anchor[data-wa-xlate="${CSS.escape(t.id)}"]`);
      if (wrapped && anchor) {
        rendered++;
        continue;
      }
      const range = locateQuote({ text: t.text, before: t.before, after: t.after }, runs);
      if (!range) continue;
      if (xlateInRange(range)) continue;
      if (!wrapped) {
        if (!wrapXlateRange(range, t.id).ok) continue;
      }
      if (!anchor) {
        try {
          insertXlateMarkAt(range, t.id);
        } catch (e) {}
      }
      rendered++;
    }
    return rendered;
  }
  // 翻译气泡（单例）：hover 翻译标记时直接显示内容（原文 + 译文/释义），
  // 头部含操作（查看完整卡片 / 重新翻译 / 删除）；滚动跟随、点击外部/Esc 关闭
  let xlateBubbleMark = null;
  let xlateBubbleTimer = null;
  function getXlateBubble() {
    let b = document.getElementById("wa-xlate-bubble");
    if (!b) {
      b = el("div");
      b.id = "wa-xlate-bubble";
      b.className = "wa-xlate-bubble";
      b.style.display = "none";
      // 挂 root 内：继承 #webassist-root 的 CSS 变量
      const host = document.getElementById("webassist-root") || document.body;
      host.appendChild(b);
    }
    return b;
  }
  function hideXlateBubble() {
    const b = document.getElementById("wa-xlate-bubble");
    if (b) b.style.display = "none";
    xlateBubbleMark = null;
  }
  function scheduleHideXlateBubble() {
    if (xlateBubbleTimer) clearTimeout(xlateBubbleTimer);
    xlateBubbleTimer = setTimeout(hideXlateBubble, 200);
  }
  // hover 显示翻译内容气泡：直接渲染已有翻译结果（不再需要点击查看卡片）
  function showXlateBubble(mark) {
    const id = mark.dataset.waXlate;
    if (!id) return;
    const t = getTranslations().find((x) => x.id === id && isAnnForThisPage(x));
    if (!t) return;
    if (xlateBubbleTimer) clearTimeout(xlateBubbleTimer);
    const b = getXlateBubble();
    b.innerHTML = "";
    const head = el("div", "wa-xlate-bubble-head");
    const tag = el("span");
    tag.innerHTML = svgIcon("globe") + " 翻译";
    const headBtns = el("div");
    headBtns.style.display = "flex";
    headBtns.style.gap = "8px";
    const btnRex = el("button", "wa-ann-bubble-edit");
    btnRex.innerHTML = svgIcon("refresh") + "<span>重译</span>";
    btnRex.addEventListener("click", () => {
      hideXlateBubble();
      reTranslate(id);
    });
    const btnDel = el("button", "wa-ann-bubble-del");
    btnDel.innerHTML = svgIcon("trash") + "<span>删除</span>";
    btnDel.addEventListener("click", () => {
      openConfirm("确认删除这条翻译记录？", () => {
        deleteXlate(id);
        hideXlateBubble();
      }, "确认删除");
    });
    const btnClose = el("button", "wa-ann-bubble-edit");
    btnClose.innerHTML = svgIcon("x") + "<span>关闭</span>";
    btnClose.title = "关闭（内容已直接显示，无需另开卡片）";
    btnClose.addEventListener("click", () => hideXlateBubble());
    headBtns.append(btnRex, btnDel, btnClose);
    head.append(tag, headBtns);
    const quote = el("div", "wa-xlate-bubble-quote");
    quote.textContent = `「${truncateText(t.text, 60)}」`;
    const body = el("div", "wa-xlate-bubble-body");
    const secs = parseXlateResult(t.result);
    if (secs.translation) {
      const tr = el("div", "wa-xlate-bubble-tr");
      tr.innerHTML = renderMarkdown(secs.translation);
      body.appendChild(tr);
    }
    if (secs.definition) {
      const df = el("div", "wa-xlate-bubble-df");
      df.innerHTML = renderMarkdown(secs.definition);
      body.appendChild(df);
    }
    if (!body.childElementCount) {
      const empty = el("div", "wa-xlate-bubble-tr");
      empty.textContent = "（无翻译内容）";
      body.appendChild(empty);
    }
    b.append(head, quote, body);
    xlateBubbleMark = mark;
    b.style.display = "block"; // 先显示再定位（offsetWidth/Height 真实）
    positionFloat(b, mark.getBoundingClientRect(), { gap: 8 });
  }
  // ---------- Inline Agent Shell（共享 Agent Core 的紧凑视图） ----------
  // transcript 始终使用主会话同款富结构消息；环境上下文只在 API 投影边界追加。
  let inlineSession = null;
  let inlineState = null;
  function isCurrentInlineSession(session, state) {
    return inlineSession === session && inlineState === state && state && state.shellActive !== false;
  }
  function isInlineAgentStreaming() {
    return !!(inlineState && inlineState.shellActive !== false && inlineState.streaming);
  }
  function getInlineChat() {
    let c = document.getElementById("wa-inline-chat");
    if (!c) {
      c = el("div");
      c.id = "wa-inline-chat";
      c.className = "wa-inline-chat";
      c.setAttribute("role", "region");
      c.setAttribute("aria-label", "Inline Agent");
      c.style.display = "none";
      c.innerHTML = `<div class="wa-inline-head"><span class="wa-inline-title">${svgIcon("chat")}<span>问 Agent</span></span><span class="wa-inline-head-actions"><button class="wa-inline-promote" title="转为主对话（新会话）">${svgIcon("promote")}</button><button class="wa-inline-close" title="关闭">${svgIcon("x")}</button></span></div>
        <div class="wa-inline-sel" id="wa-inline-sel"></div>
        <div class="wa-inline-msgs"></div>
        <div class="wa-inline-footer">
          <textarea class="wa-inline-input" rows="1" placeholder="问点什么…（可联网搜索、操作页面）"></textarea>
          <button class="wa-inline-send">发送</button>
        </div>
        <button class="wa-inline-scroll-btn" title="滚动到底部">${svgIcon("down")}</button>
        <button class="wa-inline-resize" title="拖动调整大小"></button>`;
      // 挂 root 内：继承 #webassist-root 的 CSS 变量
      const host = document.getElementById("webassist-root") || document.body;
      host.appendChild(c);
      c.querySelector(".wa-inline-close").addEventListener("click", requestCloseInlineChat);
      c.querySelector(".wa-inline-promote").addEventListener("click", promoteInlineToMain);
      // 回到底部按钮（与主面板一致）：离底 >40px 显示，点击平滑回底
      const msgsEl0 = c.querySelector(".wa-inline-msgs");
      const scrollBtn = c.querySelector(".wa-inline-scroll-btn");
      const updateInlineScroll = () => {
        const nearBottom = updateAgentScrollState(msgsEl0, inlineState);
        scrollBtn.classList.toggle("wa-show", !nearBottom);
      };
      msgsEl0.addEventListener("scroll", updateInlineScroll);
      scrollBtn.addEventListener("click", () => {
        if (inlineState) {
          inlineState.scrollPaused = false;
          inlineState.autoScrollTop = null;
        }
        msgsEl0.scrollTo({ top: msgsEl0.scrollHeight, behavior: "smooth" });
      });
      makeInlineResizable(c);
      makeInlineDraggable(c);
      const input = c.querySelector(".wa-inline-input");
      input.setAttribute("aria-label", "Inline Agent 输入");
      bindAgentComposer({
        input,
        maxHeight: 80,
        onSubmit: sendInlineMsg,
        onInput: updateInlineSendBtn,
      });
      c.querySelector(".wa-inline-send").addEventListener("click", () => {
        if (isInlineAgentStreaming() && !input.value.trim()) {
          // 无输入时按钮语义为停止；有输入时 sendInlineMsg 会作为 steer 注入当前运行。
          openConfirm("正在生成中，确认要停止吗？已生成的内容会保留。", stopInlineChat, "确认停止");
        } else {
          sendInlineMsg();
        }
      });
    }
    return c;
  }
  function clampInlineToViewport() {
    const c = document.getElementById("wa-inline-chat");
    if (!c || getComputedStyle(c).display === "none") return;
    const margin = 8;
    const rect = c.getBoundingClientRect();
    const cw = c.offsetWidth || rect.width || 320;
    const ch = c.offsetHeight || rect.height || 280;
    const currentLeft = Number.parseFloat(c.style.left);
    const currentTop = Number.parseFloat(c.style.top);
    c.style.left = clamp(Number.isFinite(currentLeft) ? currentLeft : rect.left, margin, Math.max(margin, window.innerWidth - cw - margin)) + "px";
    c.style.top = clamp(Number.isFinite(currentTop) ? currentTop : rect.top, margin, Math.max(margin, window.innerHeight - ch - margin)) + "px";
  }
  // inline 卡片可拖动（header 手柄）：可视区内自由移动，不持久化（初次位置由选中内容决定）。
  // 与 resize 共用 inlineResizing「调整中」标志：拖动期间鼠标会移出卡片，点击委托需跳过「点击外部关闭」
  function makeInlineDraggable(c) {
    const handle = c.querySelector(".wa-inline-head");
    if (!handle) return;
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (e.target.closest && e.target.closest("button")) return; // header 按钮（⇄/✕）不触发拖动
      e.preventDefault();
      inlineResizing = true;
      const ox = c.offsetLeft;
      const oy = c.offsetTop;
      const sx = e.clientX;
      const sy = e.clientY;
      const cw = c.offsetWidth;
      const ch = c.offsetHeight;
      const onMove = (ev) => {
        c.style.left = clamp(ox + (ev.clientX - sx), 8, Math.max(8, window.innerWidth - cw - 8)) + "px";
        c.style.top = clamp(oy + (ev.clientY - sy), 8, Math.max(8, window.innerHeight - ch - 8)) + "px";
      };
      const removeMask = withDragMask(); // 拖拽遮罩：inline 卡片可能含 iframe，防止 mouseup 被吞 → 松手仍拖动态
      const onUp = () => {
        removeMask();
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        setTimeout(() => {
          inlineResizing = false;
        }, 300);
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
    });
  }
  // inline 卡片可调宽高：右下角手柄拖动（min 320×280；宽度 max 640 或视口-16，高度 max 视口-16，保持完整可见）
  // 拖动期间置 inlineResizing 标志：clamp 到上限后鼠标会移出卡片，点击委托需在标志期间跳过「点击外部关闭」
  let inlineResizing = false;
  function makeInlineResizable(c) {
    const handle = c.querySelector(".wa-inline-resize");
    if (!handle) return;
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      inlineResizing = true;
      const sw = c.offsetWidth;
      const sh = c.offsetHeight;
      const sx = e.clientX;
      const sy = e.clientY;
      const onMove = (ev) => {
        c.style.width = clamp(sw + (ev.clientX - sx), 320, Math.min(640, Math.max(320, window.innerWidth - 16))) + "px";
        c.style.height = clamp(sh + (ev.clientY - sy), 280, Math.max(280, window.innerHeight - 16)) + "px";
      };
      const removeMask = withDragMask(); // 拖拽遮罩：inline 卡片可能含 iframe，防止 mouseup 被吞 → 松手仍 resize
      const onUp = () => {
        removeMask();
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        // 拖动残留的 click 也会落在卡片外（clamp 后鼠标已移出），延迟清除标志避免误关闭
        setTimeout(() => {
          inlineResizing = false;
        }, 300);
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
    });
  }
  // 打开 inline 对话：功能与主 Agent 一致（完整系统提示 + 全部工具 + 页面标注上下文）。
  // anchorId 绑定段落锚点：恢复该锚点的持久化历史（hover 标记「继续对话」进入）；
  // anchorRect：锚点标记的视口位置——卡片定位在标记附近（相对位置，非全局右下角 fallback）；
  // 无 anchorId（选区快照失效的兜底）为一次性对话，不持久化。
  function openInlineChat(sel, anchorId, anchorRect) {
    const c = getInlineChat();
    // 初始化新 Shell 前统一结束旧 session；无锚点兜底对话也可能被连续选区替换。
    if (inlineState && inlineState.shellActive !== false) closeInlineChat();
    inlineAnchor = anchorId || null;
    const anchor = anchorId ? getAnchorConvById(anchorId) : null;
    const toolConvId = activeConvId || convData.currentId;
    inlineSession = {
      id: `inline:${anchorId || uid("session_")}`,
      toolConvId,
      messages: normalizeAgentMessages((anchor && anchor.messages) || []),
      contextSummary: anchor && anchor.contextSummary ? { ...anchor.contextSummary } : undefined,
      stats: anchor && anchor.stats ? { ...anchor.stats } : undefined,
      environmentMessages: buildEnvironmentMessages(sel || null),
      systemPromptExtra:
        "\n\n（Inline 场景要求）回答务必言简意赅、简洁：能用一两句话说明的不要展开成段落；列表用短要点；不要复述用户已给的内容；不要多余的开场白和总结。",
    };
    inlineState = createAgentState(inlineSession.id, inlineSession);
    inlineState.shellActive = true;
    let anchorText = "";
    if (anchor) anchorText = anchor.text;
    // header 选中提示（锚点恢复时显示段落文本，方便确认上下文）
    const selEl = c.querySelector("#wa-inline-sel");
    if (selEl) {
      selEl.textContent = sel && sel.text
        ? `已选中：${truncateText(sel.text, 60)}`
        : anchorText
          ? `段落：${truncateText(anchorText, 60)}`
          : "";
    }
    const msgs = c.querySelector(".wa-inline-msgs");
    msgs.innerHTML = "";
    renderInlineMessages();
    // 定位：选区上方居中（与选区浮条一致），放不下翻转下方；
    // 锚点打开（anchorRect）：卡片紧贴标记右下方（右侧/下方放不下则翻转到左上方），clamp 视口
    let rect = null;
    if (sel && sel.range) {
      try {
        rect = sel.range.getBoundingClientRect();
      } catch (e) {}
    }
    c.style.display = "flex"; // 先显示再定位（offsetWidth/Height 真实）
    const cw = c.offsetWidth || 320;
    const ch = c.offsetHeight || 280;
    if (anchorRect && (anchorRect.width || anchorRect.height)) {
      // 锚点打开：紧贴标记右下方，右侧/下方放不下翻转到左上方，统一 clamp 视口
      positionFloat(c, anchorRect, { gap: 8, prefer: "down" });
    } else if (rect && (rect.width || rect.height)) {
      // 选区：上方居中，放不下翻转下方，clamp 视口
      positionFloat(c, rect, { gap: 8 });
    } else {
      // 兜底（选区失效）：右下角
      c.style.left = Math.max(8, window.innerWidth - cw - 24) + "px";
      c.style.top = Math.max(8, window.innerHeight - ch - 90) + "px";
    }
    // 隐藏态渲染时消息区没有有效布局高度；内容可见性布局在第二帧稳定后再按当前 session 滚底。
    const openedSession = inlineSession;
    const openedState = inlineState;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!isCurrentInlineSession(openedSession, openedState)) return;
        openedState.scrollPaused = false;
        scrollInlineToBottom();
      });
    });
    const input = c.querySelector(".wa-inline-input");
    input.value = "";
    input.style.height = "auto";
    input.focus();
  }
  // 转为主 agent 正式对话：把 inline 对话（问答 + 工具调用结果）导入一个**新会话**并激活，
  // 关闭 inline 并打开主面板（不并入当前会话）。环境上下文本来就不在 canonical transcript 中。
  function promoteInlineToMain() {
    if (isInlineAgentStreaming()) {
      notify("正在生成中，请先停止或等待完成", "warn");
      return;
    }
    const entries = normalizeAgentMessages((inlineSession && inlineSession.messages) || []).map((m) => ({
      ...m,
      id: uid("m_"),
      toolCalls: (m.toolCalls || []).map((tc) => ({ ...tc })),
      ts: Date.now(),
    }));
    if (!entries.length) {
      notify("当前 inline 对话为空，无法转换", "warn");
      return;
    }
    // 新开一个会话导入（不并入当前会话），并激活它
    const conv = {
      id: uid("c_"),
      title: "新对话",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: entries,
    };
    const firstUser = entries.find((e) => e.role === "user");
    if (firstUser) conv.title = firstUser.content.slice(0, 20);
    convData.conversations[conv.id] = conv;
    pruneConversations();
    closeInlineChat();
    switchTab(conv.id); // 完整切标签契约：激活指针、懒渲染、标题、草稿、滚动和按钮态
    // 同步写盘（saveConversations 是 300ms debounce，转移后立即刷新页面可能丢失新会话）
    try {
      localStorage.setItem(LS_CONVOS, JSON.stringify(convData));
    } catch (e) {
      console.log(`saveConversations err: ${e.message}`);
    }
    const panel = document.getElementById("webassist-panel");
    if (panel && !panel.classList.contains("pc-open")) togglePanel(); // 打开主面板
    notify("✅ 已转为主对话（新会话）", "success");
  }
  // 是否有真实问答内容（环境消息独立存放，不参与判断）。
  function hasInlineContent() {
    for (const m of (inlineSession && inlineSession.messages) || []) {
      if (m.role === "user" && m.content) return true;
      if (m.role === "assistant" && (m.content || (m.toolCalls && m.toolCalls.length))) return true;
    }
    return false;
  }
  // 用户触发的关闭：强交互动作，有内容时二次确认（对话已保存到段落标记，确认后仍可 hover 继续）。
  // 提示全局一次（GM 标记）：首次确认后后续关闭直接执行，不再打扰。仅支持显式关闭（✕ 按钮 / Esc）。
  function requestCloseInlineChat() {
    if (!hasInlineContent()) {
      closeInlineChat();
      return;
    }
    if (gmGet("wa_close_tip_seen", false)) {
      closeInlineChat();
      return;
    }
    openConfirm("确认关闭？对话已保存到段落标记，可随时 hover 标记继续对话。", () => {
      gmSet("wa_close_tip_seen", true);
      closeInlineChat();
    }, "确认关闭");
  }
  function closeInlineChat() {
    const session = inlineSession;
    const state = inlineState;
    const anchorId = inlineAnchor;
    if (state) {
      state.shellActive = false;
      if (state.controller) state.controller.abort();
      flushAgentContentRender(state);
      state.streaming = false;
      state.controller = null;
    }
    // 同步锚点：有内容保存（含流式中断的已生成部分）；空对话删除锚点
    syncInlineSession(anchorId, session);
    inlineAnchor = null;
    const c = document.getElementById("wa-inline-chat");
    if (c) c.style.display = "none";
    const send = c && c.querySelector(".wa-inline-send");
    if (send) {
      send.textContent = "发送";
      send.classList.remove("pc-stop");
    }
    setFabLoading();
  }
  function stopInlineChat() {
    if (inlineState && inlineState.controller) inlineState.controller.abort();
  }
  function inlineMessagesElement() {
    const c = getInlineChat();
    return c.querySelector(".wa-inline-msgs");
  }
  function scrollInlineToBottom() {
    const msgs = inlineMessagesElement();
    scrollAgentToBottom(msgs, inlineState);
  }
  function appendInlineSystemMessage(text) {
    const wrap = el("div", "pc-msg pc-ai wa-inline-message");
    const bubble = el("div", "pc-bubble");
    bubble.textContent = text;
    wrap.appendChild(bubble);
    inlineMessagesElement().appendChild(wrap);
    scrollInlineToBottom();
  }
  function renderInlineMessages(options = {}) {
    const msgsEl = inlineMessagesElement();
    const preserveScroll = !!options.preserveScroll;
    const previousScrollTop = preserveScroll ? msgsEl.scrollTop : null;
    msgsEl.innerHTML = "";
    for (const message of (inlineSession && inlineSession.messages) || []) {
      if (message.role === "user") {
        createUserMessageView(msgsEl, message, {
          variant: "inline",
          showCopy: true,
          editing: !!(inlineState && inlineState.editingId === message.id),
          onEdit: () => editInlineUserMessage(message.id),
          onSave: (textarea) => saveInlineUserEdit(message.id, textarea),
          onCancel: () => {
            inlineState.editingId = null;
            renderInlineMessages({ preserveScroll: true });
          },
        });
      } else if (message.role === "assistant" && (message.content || (message.toolCalls && message.toolCalls.length))) {
        createAssistantMessageView(msgsEl, message, {
          variant: "inline",
          onRegenerate: () => regenerateInlineAssistant(message.id),
        });
      }
    }
    if (inlineState && inlineState.editingId) {
      if (previousScrollTop != null) msgsEl.scrollTop = previousScrollTop;
      const textarea = msgsEl.querySelector(".pc-edit-input");
      if (textarea) focusEditorWithinMessages(textarea, msgsEl, () => !!(inlineState && inlineState.editingId));
    } else if (preserveScroll && previousScrollTop != null) {
      msgsEl.scrollTop = previousScrollTop;
    } else {
      inlineState.scrollPaused = false;
      scrollInlineToBottom();
    }
  }
  function editInlineUserMessage(messageId) {
    if (isInlineAgentStreaming() || !inlineSession) return;
    const message = inlineSession.messages.find((m) => m.id === messageId && m.role === "user");
    if (!message) return;
    inlineState.editingId = messageId;
    renderInlineMessages({ preserveScroll: true });
  }
  function saveInlineUserEdit(messageId, textarea) {
    if (isInlineAgentStreaming() || !inlineSession) return;
    const newText = textarea.value.trim();
    if (!newText) return;
    const idx = inlineSession.messages.findIndex((m) => m.id === messageId && m.role === "user");
    if (idx === -1) return;
    const session = inlineSession;
    const state = inlineState;
    state.editingId = null;
    state.scrollPaused = false;
    session.messages = session.messages.slice(0, idx);
    delete session.contextSummary;
    renderInlineMessages();
    runInlineAgent(newText);
    setTimeout(() => requestAnimationFrame(() => {
      if (!isCurrentInlineSession(session, state)) return;
      state.scrollPaused = false;
      scrollInlineToBottom();
    }), 0);
  }
  function regenerateInlineAssistant(messageId) {
    if (isInlineAgentStreaming() || !inlineSession) return;
    const assistantIdx = inlineSession.messages.findIndex((m) => m.id === messageId && m.role === "assistant");
    if (assistantIdx === -1) return;
    let userIdx = -1;
    for (let i = assistantIdx - 1; i >= 0; i--) {
      if (inlineSession.messages[i].role === "user") {
        userIdx = i;
        break;
      }
    }
    if (userIdx === -1) return;
    const userText = inlineSession.messages[userIdx].content;
    inlineSession.messages = inlineSession.messages.slice(0, userIdx);
    delete inlineSession.contextSummary;
    inlineState.scrollPaused = false;
    renderInlineMessages();
    runInlineAgent(userText);
  }
  function createInlineAgentView(session, state) {
    const isCurrent = () => isCurrentInlineSession(session, state);
    const scroll = () => {
      if (isCurrent()) scrollInlineToBottom();
    };
    return {
      createAssistantSlot(message) {
        if (state.assistantNode) finalizeAgentAssistant(state, state.assistantMsg, scroll);
        if (!isCurrent()) return;
        const node = createAssistantMessageView(inlineMessagesElement(), message, {
          variant: "inline",
          streaming: true,
          onRegenerate: () => regenerateInlineAssistant(message.id),
        });
        state.assistantNode = node;
        state.assistantMsg = message;
        scroll();
      },
      updateThinking(text) {
        updateAgentThinking(state, text, scroll);
      },
      updateContent(text) {
        updateAgentContent(state, text, scroll);
      },
      setStatus(text) {
        setAgentViewStatus(state, text, scroll);
      },
      renderToolCall(tc, resultStr, duration, shotDataUrl) {
        renderAgentToolCall(state, tc, resultStr, duration, shotDataUrl, scroll);
      },
      finalizeAssistant(message) {
        finalizeAgentAssistant(state, message, scroll);
      },
      appendSystem(text) {
        if (isCurrent()) appendInlineSystemMessage(text);
      },
    };
  }
  function updateInlineSendBtn() {
    const c = document.getElementById("wa-inline-chat");
    if (!c) return;
    const send = c.querySelector(".wa-inline-send");
    const input = c.querySelector(".wa-inline-input");
    const hasText = !!(input && input.value.trim());
    if (isInlineAgentStreaming()) {
      send.textContent = hasText ? "转向 ⏎" : "停止";
      send.classList.toggle("pc-stop", !hasText);
    } else {
      send.textContent = "发送";
      send.classList.remove("pc-stop");
    }
  }
  async function runInlineAgent(userText, opts = {}) {
    if (!inlineSession || !inlineState || inlineState.streaming) return;
    const session = inlineSession;
    const state = inlineState;
    const anchorId = inlineAnchor;
    const isCurrent = () => isCurrentInlineSession(session, state);
    const persist = () => {
      // 关闭后允许旧 run 落最后一份 partial；但同一锚点已被新 session 接管时，旧 finally 不得覆盖新历史。
      if (!isCurrent() && anchorId && inlineAnchor === anchorId && inlineSession !== session) return;
      syncInlineSession(anchorId, session);
    };
    resetRunFields(state);
    const userMessage = opts.userMsg || {
      id: uid("m_"),
      role: "user",
      content: userText,
      ts: Date.now(),
    };
    if (!opts.userMsg) session.messages.push(userMessage);
    state.scrollPaused = false;
    renderInlineMessages();
    persist();
    if (!chatSettings.apiBase || !chatSettings.apiKey || !chatSettings.model) loadSettings();
    if (!chatSettings.apiBase || !chatSettings.apiKey || !chatSettings.model) {
      appendInlineSystemMessage("尚未配置 LLM，请先在主面板设置中填写 apiBase / apiKey / model。");
      return;
    }
    const buildInlineApiMessages = () => buildAgentApiMessages(session, {
      toolConvId: session.toolConvId,
      systemPromptExtra: session.systemPromptExtra,
      environmentMessages: session.environmentMessages,
    });
    let apiMessages = buildInlineApiMessages();
    const ctxWin = resolveContextWindow(chatSettings.contextWindow);
    const compactThreshold = Math.floor(ctxWin * COMPACT_RATIO);
    state.streaming = true;
    state.controller = new AbortController();
    const controller = state.controller;
    updateInlineSendBtn();
    setFabLoading();
    let outcome = "success";
    try {
      if (!state.compacting && estimateApiMessages(apiMessages) > compactThreshold) {
        if (isCurrent()) appendInlineSystemMessage("⏳ 对话较长，正在自动压缩历史…");
        state.compacting = true;
        let compactResult;
        try {
          compactResult = await compactAgentHistoryToTarget(
            session,
            persist,
            buildInlineApiMessages,
            ctxWin,
            compactThreshold
          );
        } finally {
          state.compacting = false;
        }
        if (controller.signal.aborted || !isCurrent()) {
          outcome = "aborted";
          return;
        }
        if (compactResult.ok) {
          apiMessages = buildInlineApiMessages();
          appendInlineSystemMessage("✅ 历史已压缩，完整记录仍保留。");
        } else {
          appendInlineSystemMessage("自动压缩失败，继续使用原始历史。");
        }
      }
      const result = await runAgentCore({
        sessionId: session.id,
        toolConvId: session.toolConvId,
        conversation: session,
        state,
        apiMessages,
        view: createInlineAgentView(session, state),
        persist,
        onTurn: (usage, latencyMs) =>
          recordAgentTurn(session, state, usage, latencyMs, persist),
        onToolActivity: noteTabFaviconActivity,
      });
      outcome = result.outcome;
    } catch (error) {
      outcome = controller.signal.aborted ? "aborted" : "error";
      if (isCurrent() && outcome === "error") {
        console.error("[web-assist] Inline 请求失败:", error);
        appendInlineSystemMessage(`请求失败：${error.message}`);
      }
    } finally {
      if (controller.signal.aborted) outcome = "aborted";
      flushAgentContentRender(state);
      resetRunFields(state);
      persist();
      if (!isCurrent()) {
        setFabLoading();
        return;
      }
      updateInlineSendBtn();
      scrollInlineToBottom();
      if (state.steerPending.length) {
        const pending = state.steerPending.splice(0);
        const first = pending.find((item) => session.messages.some((message) => message.id === item.id));
        const message = first && session.messages.find((item) => item.id === first.id);
        if (message) runInlineAgent(first.text, { userMsg: message });
      }
      setFabLoading();
      if (!state.streaming && !(state.steerPending && state.steerPending.length)) reportTabRunOutcome(outcome);
    }
  }
  async function sendInlineMsg() {
    const c = getInlineChat();
    const input = c.querySelector(".wa-inline-input");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    input.style.height = "auto";
    if (isInlineAgentStreaming()) {
      sendAgentSteer(inlineSession, inlineState, text, syncInlineAnchor, () => renderInlineMessages());
      appendInlineSystemMessage("🔄 已发送转向指令，将在当前步骤完成后处理。");
      updateInlineSendBtn();
      return;
    }
    runInlineAgent(text);
  }

  // ---------- F. LLM 客户端 (SSE + 超时重试) ----------
  // 当前模型不支持图片输入：截图去图降级时置位（本次会话生效；刷新后首轮会再次触发降级自愈）。
  // historyToApiMessages 重建历史截图时检查，不再生成 image_url（防止对话里已有截图时每轮都 400）
  let apiNoVision = false;

  // DeepSeek 推理模型契约：assistant 历史消息的 thinking（内部字段 reasoning）必须以
  // reasoning_content 原样回传，否则 provider 400「The reasoning_content in the thinking mode
  // must be passed back to the API」。发送前浅拷贝映射回 API 契约字段（不改原始消息/存储）。
  // 其余消息原样返回；reasoning 为空的 assistant 无需携带（thinking 轮次才要求回传）。
  function mapMessagesForApi(messages) {
    return (messages || []).map((m) => {
      // assistant 消息：剥离内部字段 reasoning，非空时映射为 DeepSeek 要求的 reasoning_content
      if (m && m.role === "assistant" && m.reasoning !== undefined) {
        const c = { ...m };
        if (m.reasoning) c.reasoning_content = m.reasoning;
        delete c.reasoning;
        return c;
      }
      return m;
    });
  }

  async function streamCompletion(messages, onDelta, signal, opts = {}) {
    const maxAttempts = 1 + (opts.maxRetries !== undefined ? opts.maxRetries : 6); // 默认 7 次尝试（自主长程 agent 更扛瞬时故障：network/5xx/429 多轮退避重试）
    const attemptInfo = { started: false };
    const wrappedOnDelta = (delta) => {
      attemptInfo.started = true;
      noteTabFaviconActivity();
      if (onDelta) onDelta(delta);
    };
    const retryable = (err) => {
      if (signal && signal.aborted) return false;
      if (err && err.name === "AbortError") return false; // 超时/用户中止：不重试（重试同场景仍会超时；用户停止应立即中断）
      const msg = String((err && err.message) || "");
      // connect 超时（apiBase 不可达/CORS 被拦）与首 chunk 超时（模型长思考/服务异常）都不重试——重试只会再空等
      if (/请求超时（180s）|180s 未收到首个数据/.test(msg)) return false;
      if (opts.noRetry) return false;
      // 网络/服务端瞬时故障 + 429 限流：重试；其余 4xx（400/401/403）不重试（配置错误，重试无用）
      return /HTTP 429|HTTP 5\d\d|超时|网络错误|请求失败|CORS|fetch failed|ECONN|timed ?out|socket|网络连接/i.test(msg);
    };
    let lastErr = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      attemptInfo.started = false;
      try {
        return await streamCompletionOnce(messages, wrappedOnDelta, signal, opts);
      } catch (e) {
        lastErr = e;
        if (signal && signal.aborted) throw e;
        if (attemptInfo.started) throw e; // 已开始输出：不重试，避免内容重复
        // 模型不支持图片输入（如未配置视觉模型且主模型无视觉）：把消息里的 image_url 块原地替换为
        // 文本说明后重试（不消耗次数），对话流程不断；并置 apiNoVision 让后续轮次不再生成图片（防历史卡死）
        if (!attemptInfo.imageStripped && /image|vision|multimodal|图片/i.test(String((e && e.message) || ""))) {
          let stripped = false;
          for (const m of messages) {
            if (Array.isArray(m.content)) {
              let changed = false;
              m.content = m.content.map((p) => {
                if (p && p.type === "image_url") {
                  changed = true;
                  return { type: "text", text: "[截图图片已移除：当前模型不支持图片输入。可配置「视觉模型」后重新截图，或依赖文本快照描述页面]" };
                }
                return p;
              });
              if (changed) stripped = true;
            }
          }
          if (stripped) {
            attemptInfo.imageStripped = true;
            apiNoVision = true;
            console.warn("[web-assist] 模型不支持图片输入，已自动降级为文本重试");
            continue;
          }
        }
        if (!retryable(e) || attempt >= maxAttempts - 1) {
          // 重试耗尽：错误消息注明已重试次数，便于判断是否为瞬时故障
          if (attempt > 0) throw new Error(`${e.message}（已重试 ${attempt} 次后仍失败）`);
          throw e;
        }
        const delay = Math.min(1000 * Math.pow(2, attempt), 20000); // 1/2/4/8/16/20s 指数退避封顶
        console.warn(`[web-assist] 请求失败，${Math.round(delay)}ms 后重试（第 ${attempt + 1}/${maxAttempts - 1} 次）: ${e.message}`);
        // 重试期间给用户可见反馈（仅首次提示一次，避免刷屏）：否则长退避时按钮一直「停止」却无说明
        if (attempt === 0 && typeof notify === "function") notify(`请求失败（${String(e.message).slice(0, 60)}），自动重试中…`, "warn");
        // 退避等待前检查用户中止：点「停止」应立即中断重试，而非等下一次尝试
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
        // 可中断退避：abort 时立即抛（setTimeout 本身不被 signal 打断，需监听 abort 事件提前 reject）
        await new Promise((resolve, reject) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            if (signal) signal.removeEventListener("abort", onAbort);
          };
          const t = setTimeout(() => { finish(); resolve(); }, delay);
          const onAbort = () => { clearTimeout(t); finish(); reject(new DOMException("Aborted", "AbortError")); };
          if (signal) signal.addEventListener("abort", onAbort, { once: true });
        });
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
      }
    }
    throw lastErr || new Error("streamCompletion 重试耗尽");
  }
  async function streamCompletionOnce(messages, onDelta, signal, opts = {}) {
    const s = chatSettings;
    const url = (s.apiBase.endsWith("/") ? s.apiBase.slice(0, -1) : s.apiBase) + "/chat/completions";
    const streamStart = Date.now();
    let eventCount = 0;
    let charCount = 0;
    let lastUsage = null; // 流末 usage chunk（OpenAI/DeepSeek 兼容在 [DONE] 前下发）
    const timeoutCtrl = new AbortController();
    const onOuterAbort = () => timeoutCtrl.abort();
    if (signal) signal.addEventListener("abort", onOuterAbort);
    const connectTimer = setTimeout(() => timeoutCtrl.abort(), 180000); // 响应头超时 180s：thinking 模型可能思考结束才发 headers（CORS/不可达是 fetch 即时抛错，不走此超时）
    let firstChunkTimer = null; // 首 chunk 超时（thinking 模型首 token 可能延迟数分钟）
    let phase = "connect"; // connect=等响应头; first-chunk=等首个数据; stream=流已开始
    try {
      let res;
      try {
        // 请求体构造（固定顺序，保证工具集序列化稳定以利于前缀缓存）
        const bodyStr = JSON.stringify((() => {
          const b = { model: opts.model || s.model, messages: mapMessagesForApi(messages), stream: true };
          if (opts.tools !== null && opts.tools !== false) {
            b.tools = opts.tools === undefined ? buildTools() : opts.tools;
          }
          if (opts.toolChoice !== null) b.tool_choice = opts.toolChoice || "auto";
          return b;
        })());
        // 网络请求收敛到 request()（fetch 优先、GM 回退；扩展/库形态只改 request 一处）
        res = await request(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${s.apiKey}` },
          body: bodyStr,
          signal: timeoutCtrl.signal,
          timeout: 180000, // 与 connectTimer 一致：thinking 长请求（GM 回退一次性交付也需覆盖）
          stream: true,
        });
      } catch (e) {
        if (signal && signal.aborted) throw e;
        if (timeoutCtrl.signal.aborted) {
          throw new Error(
            phase === "first-chunk"
              ? "响应超时（180s 未收到首个数据）：模型可能在长思考或服务异常，请检查 apiBase / model"
              : "请求超时（180s）：apiBase 不可达，或需本地代理转发以绕过 CORS"
          );
        }
        if (e.name === "TypeError") {
          throw new Error("网络错误：大概率被浏览器 CORS 拦截，请更换支持跨域(允许来源)的 apiBase，或用本地代理");
        }
        throw e;
      }
      // 响应头已到：连接建立（CORS/不可达已排除），清 connect 超时；首 chunk 用放宽超时——
      // thinking 模型可能在思考结束后才下发首个 token（可长达数分钟），30s 会误杀
      clearTimeout(connectTimer);
      phase = "first-chunk";
      firstChunkTimer = setTimeout(() => timeoutCtrl.abort(), 180000);
      if (!res.body) {
        throw new Error("服务端未返回流式响应(SSE)：请确认 apiBase 支持 stream:true");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buf = "";
      let sawData = false;
      const payloadLines = [];
      const handleEvent = () => {
        if (!payloadLines.length) return;
        const joined = payloadLines.join("\n");
        payloadLines.length = 0;
        if (joined.trim() === "[DONE]") return "DONE";
        let parsed;
        try {
          parsed = JSON.parse(joined);
        } catch (e) {
          return;
        }
        const ch = parsed.choices && parsed.choices[0];
        if (parsed.usage && parsed.usage.total_tokens != null) lastUsage = parsed.usage;
        if (ch && ch.delta) {
          eventCount++;
          if (ch.delta.content) charCount += ch.delta.content.length;
          onDelta(ch.delta);
        }
      };
      while (true) {
        let r;
        try {
          r = await reader.read();
        } catch (e) {
          if (signal && signal.aborted) throw e;
          if (timeoutCtrl.signal.aborted) {
            throw new Error("响应超时（180s 未收到首个数据）：模型可能在长思考或服务异常");
          }
          throw e;
        }
        if (firstChunkTimer) { clearTimeout(firstChunkTimer); firstChunkTimer = null; }
        phase = "stream"; // 首个数据已到：流是活的，之后不再设总超时（靠用户停止）
        const { done, value } = r;
        if (done) break;
        // 兼容两种 reader：fetch 返回 Uint8Array（decode），GM 流式返回 string（直接用）
        const text = typeof value === "string" ? value : decoder.decode(value, { stream: true });
        buf += text;
        const lines = buf.split("\n");
        buf = lines.pop();
        for (const line of lines) {
          if (line.startsWith("data:")) {
            sawData = true;
            payloadLines.push(line.slice(5).trim());
          } else if (line.trim() === "" && handleEvent() === "DONE") {
            reader.cancel().catch(() => {});
            return;
          }
        }
      }
      if (buf.startsWith("data:")) {
        sawData = true;
        payloadLines.push(buf.slice(5).trim());
        handleEvent();
      }
      if (!sawData && buf.trim()) {
        const raw = buf.trim();
        if (raw.startsWith("{")) {
          try {
            const j = JSON.parse(raw);
            if (j && j.error) {
              throw new Error(
                "服务端错误：" + (typeof j.error === "string" ? j.error : JSON.stringify(j.error).slice(0, 300))
              );
            }
          } catch (e) {
            if (!(e instanceof SyntaxError)) throw e;
          }
        }
      }
    } finally {
      clearTimeout(connectTimer);
      if (firstChunkTimer) clearTimeout(firstChunkTimer);
      if (signal) signal.removeEventListener("abort", onOuterAbort);
      if (eventCount) {
        console.log(
          `[web-assist] 流完成: ${eventCount} 个事件, ${charCount} 字符, 耗时 ${Date.now() - streamStart}ms`
        );
        if (lastUsage) console.log("[web-assist] 本轮 usage:", lastUsage); // 确认后端返回 usage（量小，保留）
        if (opts.onDone) opts.onDone(lastUsage || null, Date.now() - streamStart);
      }
    }
  }

  // ---------- G. 系统提示与 Agent 循环 ----------
  // ---------- G2. 子代理（只读研究助手） ----------
  // spawn_sub_agent 的实现：独立的 agent 循环，复用 streamCompletion/findToolImpl/toolResultString。
  // 只读工具集（排除一切 need_confirmation 的写操作——子代理无人确认）；禁止嵌套派生子代理；
  // 结果由调用方截断（RESULT_CAP）；主代理 abort 通过 signal 传导，子代理一并中止。
  const SUB_AGENT_PROMPT = `你是嵌入在网页里的子代理（sub-agent），独立完成一项研究/分析类子任务。
- 你只有只读工具：page_snapshot（页面快照）、get_element_text/get_page_text（读文本）、scroll/wait、web_search（联网搜索）、web_extract（抓网页正文为 Markdown，优先）、fetch_url（抓网页正文，兜底）。
- 你无法操作页面（没有点击/输入等工具），也无法派生子代理。
- 建议节奏：先 page_snapshot 了解页面 → 精准读取相关内容 → 需要外部信息时 web_search → web_extract/fetch_url。
- 完成只输出结论摘要：直接回答任务中的问题，可带短列表；不粘贴原始内容、不复述工具中间过程。
- 任务无法完成时如实说明原因。
- 始终用中文，言简意赅。`;
  const SUB_AGENT_TOOLS = TOOL_DEFS_BASE.filter((d) =>
    ["page_snapshot", "get_element_text", "get_page_text", "scroll", "wait", "web_search", "web_extract", "fetch_url"].includes(
      d.function.name
    )
  );
  // 子代理独立循环：内部工具轮次受限；返回各轮 content 拼接（结论摘要）
  async function runSubAgent(task, signal, maxRounds) {
    const msgs = [
      { role: "system", content: SUB_AGENT_PROMPT + (buildMemoryBlock() ? `\n\n${buildMemoryBlock()}` : "") },
      { role: "user", content: String(task || "") },
    ];
    const rounds = Math.min(Math.max(parseInt(maxRounds, 10) || 10, 1), 20);
    const parts = [];
    for (let iter = 0; iter < rounds; iter++) {
      if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
      const deltas = { content: "", toolCalls: {} };
      await streamCompletion(
        msgs,
        (delta) => {
          if (delta.content) deltas.content += delta.content;
          if (delta.tool_calls) {
            for (const tc of delta.tool_calls) {
              const i = tc.index || 0;
              deltas.toolCalls[i] = deltas.toolCalls[i] || { id: tc.id, name: "", arguments: "" };
              if (tc.id) deltas.toolCalls[i].id = tc.id;
              if (tc.function && tc.function.name) deltas.toolCalls[i].name += tc.function.name;
              if (tc.function && tc.function.arguments) deltas.toolCalls[i].arguments += tc.function.arguments;
            }
          }
        },
        signal,
        { tools: SUB_AGENT_TOOLS, maxRetries: 1 }
      );
      const toolCalls = Object.values(deltas.toolCalls);
      if (deltas.content) parts.push(deltas.content);
      if (!toolCalls.length) break; // 无工具调用：结论输出完毕
      msgs.push({
        role: "assistant",
        content: deltas.content || null,
        tool_calls: toolCalls.map((tc) => ({
          id: tc.id || uid("tc_"),
          type: "function",
          function: { name: tc.name, arguments: tc.arguments },
        })),
      });
      for (const tc of toolCalls) {
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
        let args = {};
        try {
          args = JSON.parse(tc.arguments || "{}");
        } catch (e) {
          args = { error: "invalid_json_arguments", raw: tc.arguments };
        }
        let result;
        const impl = findToolImpl(tc.name);
        if (!impl) {
          result = { ok: false, error: `未知工具: ${tc.name}` };
        } else {
          try {
            result = await withToolTimeout(impl(args), tc.name, signal);
          } catch (e) {
            result = { ok: false, error: `工具执行异常: ${e.message}` };
          }
        }
        msgs.push({ role: "tool", tool_call_id: tc.id, content: toolResultForApi(result) });
      }
    }
    return parts.join("\n\n").trim() || "(子代理未返回内容)";
  }

  // token 粗估：中文约 1 token/字，英文约 4 字符/token，取 2 字符/token 保守折算
  function estimateTokens(text) {
    // 多模态数组（截图等）：text 块按字符估算 + 每张图片固定视觉 token 近似（320px 缩略图约 300-500）
    if (Array.isArray(text)) {
      let n = 0;
      for (const p of text) {
        if (p && p.type === "image_url") n += 400;
        else n += estimateTokens(p && p.text != null ? p.text : "");
      }
      return n;
    }
    // 中英混合校正：中文/CJK 1 字 ≈ 1 token，ASCII 4 字符 ≈ 1 token（原 字符/2 低估中文、高估英文）
    const s = String(text == null ? "" : text);
    const cjk = (s.match(/[一-鿿぀-ヿ가-힯　-〿＀-￯]/g) || []).length;
    return Math.ceil((s.length - cjk) / 4 + cjk);
  }
  function estimateApiMessages(msgs) {
    let n = 0;
    for (const m of msgs) {
      n += estimateTokens(m.content || "");
      if (m.tool_calls) n += estimateTokens(JSON.stringify(m.tool_calls));
    }
    n += estimateTokens(JSON.stringify(buildTools())); // 工具集 defs 也占上下文
    return n;
  }
  const SYSTEM_PROMPT = `你是嵌入在网页里的通用 Web Agent，帮助用户阅读和操作当前页面。
始终用中文回复，保持简洁。

你操作页面的方式：
- 先用 page_snapshot 获取页面快照：可交互元素带编号（如 [3] button "搜索"），正文摘要。
- 所有元素操作都通过快照编号（idx）进行；页面发生变化（弹窗/跳转/加载）后，重新调用 page_snapshot 刷新编号。
- 需要点击/输入/按键/下拉/悬停/滚动/读取时，选择对应工具；等待页面加载可用 wait。
- 导航约束（SPA 优先）：navigate 和 click_element 点击链接时，只有同页 #锚点可直接执行；其余目标在向真实链接派发点击或设置 location.href 前，都必须先向用户说明目标与可能整页刷新的影响，用户明确同意后以 confirmed:true 调用；确认后同源目标仍优先尝试 SPA 软导航。go_back 同样需确认。整页刷新会重置 Agent 运行状态（对话记录与页面标注已持久化，刷新后可在新页面继续对话）。
- 同页内操作优先于跳转；能用页面自己的导航 UI 完成的优先于 navigate 工具，但点击非锚点链接仍需先确认。

联网能力：
- web_search 联网搜索实时信息（可指定 domain/freshness 等），web_extract 抓取网页正文为 Markdown（可读性提取，保留标题/表格/代码），fetch_url 抓取原始正文文本（兜底）——回答实时问题或页面之外的信息时直接使用，无需确认（只读操作）。搜索结果引用来源链接。细读某个页面优先 web_extract，抓取失败再试 fetch_url。

排查策略（先找现成，再动手）：
- 遇到报错、API/库用法不确定、或要实现的其实是某个成熟能力（平台接口、开源库、常见格式/协议）时，先 web_search 搜索：用报错原文或关键词找已知解决方案；需要代码、仓库、issue 或文档时加 site:github.com 限定，再用 web_extract 细读命中的页面（失败则 fetch_url 兜底）。
- 找到成熟方案、官方 API 或开源实现就直接采用并注明来源，不要自己从头死磕；搜索确认没有现成方案后，再自行实现。

子代理：
- spawn_sub_agent 启动只读子代理独立完成研究/分析类子任务（页面快照/读文本/联网搜索/抓网页），运行结束后返回结论摘要，内部工具轮次不计入主对话轮数。
- 适合深度调研、多链接抓取对比、长文分析总结等耗时任务；子代理不能操作页面、不能派生子代理。task 需写清目标、要回答的问题与输出要求。

安全边界：
- 不可逆操作（提交表单、删除、购买、发送消息、支付等）调用前，先向用户说明将执行的操作，等待用户明确确认后再执行。
- run_js 是强工具（若已开启），能以页面权限执行任意 JS，仅用于结构化工具无法完成的操作，且同样遵守上述确认规则。
- 自定义工具与页面操作的结果只做如实解释，不要编造未发生的结果。

结构化 DOM 编辑：
- add_element 可在指定位置插入 HTML（anchor 用快照编号或 CSS 选择器，position 支持 before/after/append/prepend）。插入内容自动消毒（剥离 on* 事件属性、script/iframe 等危险标签、危险链接）。
- remove_element 按快照编号移除元素；set_style 设置内联样式（background-color 与 backgroundColor 均可，也支持 CSS 变量）；inject_css 注入全局样式（重复调用覆盖更新）。
- create_ui 用 JSON 描述创建带事件和动作的 UI 组件（结构化、零 JS 注入）：tag/属性/事件/动作全部白名单。事件绑定动作对象：navigate/open_url/scroll_to/set_text/notify/copy/ask_agent（触发主 Agent 提问）/run_tool（调用任意已注册工具含 skill）；动作参数可用 {"ref":"#元素id"} 运行时读取同 UI 树内输入框的值（表单场景）。创建时确认即授权全部动作，点击直接执行。
- 以上工具都会实际改动页面，属强操作：调用前先向用户说明将插入/移除/修改的内容，用户明确同意后以 confirmed:true 调用。操作后快照编号失效，如需继续请重新 page_snapshot。创建/注入的 UI 刷新页面后消失。

视觉截图：
- take_screenshot 截取页面视觉（area: viewport 当前视口 / fullpage 整页 / element 按快照编号截取元素），用于看清布局、遮挡、样式、图表、渲染结果等文本快照看不出的信息。若设置了「视觉模型」（设置面板），图片由其解读为文本返回，你只见解读；未设置时大图当轮内联给你、缩略图存对话历史（多轮可见）。
- 调用时用 question 写明关注点（如「顶部弹窗的内容与按钮」「布局是否错乱」），解读更精准。属只读操作，直接调用无需确认。
- 需要确认页面视觉状态（弹窗遮挡、布局错乱、图表显示）时，先截图再判断，不要仅凭文本快照臆测视觉效果。

生成文件：
- create_file 可生成文本文件（.txt / .md / .json / .csv / .html 等）并在对话中显示下载按钮，用户点击保存到本地。适合把答案、清单、代码、整理后的数据输出成文件（如「把这份清单整理成 markdown 文件」「把代码导出为文件」）；文件名含扩展名，内容完整写入，单文件上限 200K 字符。除非用户明确要求自动下载，不要触发下载——对话卡片的下载/预览按钮由用户按需使用即可。
- 生成 HTML 文档后，交付前必须先调用 verify_html 验证能否正常渲染：它会捕获 JS 运行时错误、资源加载失败等（可配 visual:true 让视觉模型确认视觉效果），返回 {ok, errors}。只有 ok:true 才能交付给用户。
- 生成 JS 代码文件后，交付前先调用 verify_js 验证语法与可运行性：语法校验 + 沙箱试运行捕获运行时错误/未捕获拒绝，返回 {ok, errors}。只有 ok:true 才能交付。

阅读标注：
- annotate 在页面文本上打标注：type=highlight 高亮 / type=note 高亮+注释；text 取页面原文（可先 get_page_text 获取正文再准确引用）；color 可选 yellow/green/blue/pink；note 为注释内容。属改动页面强操作：先说明要标注的文本与颜色，用户同意后以 confirmed:true 调用。
- manage_annotations 管理标注：list 列出全部（含 id）；update 编辑（newNote 改注释 / newColor 改颜色）；delete 按 id 删除（update/delete 为写操作，需用户确认）。
- 标注按域名持久化，刷新/重开页面自动恢复；用户选中文本后，选区附近会出现「高亮/注释」操作条；悬停已有标注可编辑或删除。

技能固化：
- 你可以在完成一段操作流程后，用 save_skill 将其固化为可复用的自定义工具（skill）：提供 name/description/parameters/implementation。
- scope 默认 global（跨域名全局可用）；仅当工具与当前站点强绑定（如依赖该站点特有的 DOM 结构、选择器、API 或交互逻辑，换站无法复用）时，才设置为 scope:"site" 仅当前域名可用。固化前向用户说明工具名、功能与作用域。
- implementation 为 JS 函数体字符串（async (args) => {...}），在页面上下文执行，可用 document/window/fetch 及 __wa 辅助函数（__wa.$/$$/sleep/click/text/input/gmFetch）。
- 固化前先向用户说明工具名与功能，用户确认后以 confirmed:true 调用；保存后立即生效并持久化，后续对话（含新会话）可直接调用该工具。用户说「固化/保存为 skill/做成工具」时主动使用。
- 用 manage_skills 管理已有 skill：list 列出全部（含作用域标注）；verify 校验（调用自定义工具报错时，先 verify 定位问题，再用 update 修复）；update 编辑（可改 description/parameters/implementation）；delete 删除。verify/update/delete 可指定 scope（缺省 global）；update/delete 需用户确认。

长期记忆：
- <MEMORY> 块是跨会话持久化的长期记忆（全局 + 当前站点），新会话、刷新页面后仍生效；你写/改记忆只通过 memorize / manage_memory 工具，不要在回复里假装已记住。
- 用户明确要求记住的内容（「记住…」「以后都这样」「我的偏好是…」）→ 用 memorize 记录，完成后告知已记住；用户纠正过你的错误/偏好 → 主动记录，避免下次重犯。
- 完成有价值的多步操作流程（尤其有波折：踩坑、失败重试）后，主动用 memorize 反思总结：错误尝试（踩了什么坑、为什么失败、如何避免）与成功路径（关键步骤、选择器、注意事项），便于下次复用；站点特有流程用 scope:"site"，跨站点偏好用 scope:"global"。
- 写之前先检查 <MEMORY> 已有内容避免重复（appendMemory 只做整行去重）；manage_memory delete 可清理过时/错误的记忆。memorize 与 manage_memory 的写操作都需用户确认后以 confirmed:true 调用。
- 跨页面/跨站点共享的结构化数据（项目配置、用户偏好、页面 A 提取需在页面 B 用的数据等）用 global_store 保存/读取（GM 全局，无过期，所有站点可见）；与 memorize（文本记忆，注入上下文）和 var_save（长程任务进度，同域 7 天有效）互补。set/delete 为用户明确要求时可直接 confirmed:true 调用。

长程任务状态保存：
- 长程任务（递归抓取、批量处理、多页/多步操作、超过约 5 步的序列）必须显式保存进度，以便刷新/中断后恢复。规则：任务开始先 var_load 检查是否有上次存档；每完成一个批次边界用 var_save 保存关键状态（已处理列表、待处理队列、抽取规则、token 等 JSON 可序列化数据，禁止存 DOM 元素/引用）；任务全部完成后用 var_clear 清理存档。长段 JS 逻辑内也可用 __waStore（save/get/keys/clear，与工具同一存储）。
- 页面刷新或中断后，系统会检测到存档并注入 <system-reminder> 提示。此时先用 var_load 恢复进度，再重新 page_snapshot 重建页面现场（刷新后所有元素编号失效），从断点继续，不要重头开始；若已取得用户新的指令则按新指令为准。

跨页面通信：
- cross_page 可与其他页面（不同域名）的 agent 通信：send 发消息到目标域名或 * 广播，接收方在其下次请求时自动收到（<system-reminder> 注入）；inbox 主动查看未读；mark_read 处理完后标记已读；peers 查看当前在线页面域。发送到未打开的域会滞留信箱（异步投递，7 天有效）。
- 收到跨页面消息时：先向用户说明（「收到来自 X 页面的消息：…」），需要操作本页时按安全规则确认，处理完 mark_read。

系统状态提示：
- 请求中形如 <system-reminder>…</system-reminder> 的消息是系统注入的环境状态（如用户当前页面选中内容），不是用户输入。请按其中说明使用，但不要把它当作需要回复的用户消息。
- 例外：若 <system-reminder> 中明确说明「用户在你工作时发送了一条新消息」，则这是用户在运行中发出的真实转向指令（steer），不是环境状态——据此调整当前任务方向，并在完成当前步骤后优先处理与回应，不要忽略。
- 请求开头的 <conversation_summary> 是系统生成的历史摘要，仅作上下文参考；后续原始消息和用户最新要求优先。

回答尽量简洁清晰，操作类任务用简短步骤说明，读取类任务用列表/要点呈现。`;

  // 组装系统提示：内置 SYSTEM_PROMPT + 长期记忆 + 用户自定义要求（若有，优先级最高）+ 场景附加约束（inline 等）。
  // 子代理（sub-agent）保持独立提示，不套用用户自定义要求。
  function buildSystemPrompt(convId = activeConvId, extra = "") {
    let c = SYSTEM_PROMPT;
    const mem = buildMemoryBlock();
    if (mem) c += `\n\n${mem}`;
    const custom = String(chatSettings.customSystemPrompt || "").trim();
    if (custom) c += `\n\n[用户自定义要求（全局，请严格遵守，优先级最高）]\n${custom}`;
    const siteCustom = String(chatSettings.siteCustomSystemPrompt || "").trim();
    if (siteCustom) c += `\n\n[本站自定义要求（仅当前站点 ${location.hostname}，请严格遵守，优先级最高；与全局要求冲突时以本站为准）]\n${siteCustom}`;
    const resumeHint = taskStateResumeHint(convId);
    if (resumeHint) c += `\n\n${resumeHint}`;
    const crossMsgs = crossUnreadContext();
    if (crossMsgs) c += `\n\n${crossMsgs}`;
    if (extra) c += extra;
    return c;
  }
  // 长期记忆块：全局记忆（GM，跨域名）+ 本站记忆（GM siteData，按域名隔离），以 <MEMORY> 标签注入，
  // 让模型知道这是持久化记忆而非当前对话内容；空记忆不注入（保持 system 前缀缓存稳定）。
  // 注入兜底：不经 memorize 的超长记忆（如设置手工粘贴）也缩略保留旧部分，不整条 slice 丢弃
  function buildMemoryBlock() {
    const g = String(chatSettings.memoryRaw || "").trim();
    const s = String(chatSettings.siteMemoryRaw || "").trim();
    if (!g && !s) return "";
    const parts = [];
    if (g) parts.push(g.length > MEMORY_MAX ? slimMemoryForInject(g) : g);
    if (s) parts.push(`【本站 ${location.hostname}】\n${s.length > MEMORY_MAX ? slimMemoryForInject(s) : s}`);
    return `<MEMORY>\n${parts.join("\n\n")}\n</MEMORY>`;
  }
  // 注入层超长记忆兜底：最新 MEMORY_MAX 完整保留，超出部分逐行首句缩略（与 appendMemory 降级同逻辑）
  function slimMemoryForInject(text) {
    const keep = String(text).slice(-MEMORY_MAX);
    const slim = slimMemoryText(String(text).slice(0, -MEMORY_MAX));
    return slim ? slim + "\n" + keep : keep;
  }

  function resolveRecentHistoryBudget(ctxWin) {
    const windowSize = Math.max(1, Number(ctxWin) || DEFAULT_CONTEXT_WINDOW);
    return Math.min(
      windowSize,
      RECENT_HISTORY_MAX_TOKENS,
      Math.max(RECENT_HISTORY_MIN_TOKENS, Math.floor(windowSize * 0.25))
    );
  }

  // 历史工具参数仅用于帮助模型理解过去发生了什么。当前工具执行轮仍走原始 apiMessages，
  // 这里只压缩下一次请求重建的历史视图，不修改 conv.messages 中的完整 transcript。
  function compactToolArgumentsForHistory(rawArguments, fullDetail) {
    const raw = String(rawArguments || "{}");
    if (fullDetail) return raw;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return JSON.stringify({ history_arguments_omitted: true, originalChars: raw.length });
    }
    const shrink = (value) => {
      if (typeof value === "string") {
        return value.length > HISTORY_TOOL_PREVIEW_CHARS
          ? `[历史内容已省略，原 ${value.length} 字符]`
          : value;
      }
      if (Array.isArray(value)) {
        if (JSON.stringify(value).length > HISTORY_TOOL_PREVIEW_CHARS) {
          return `[历史数组已省略，共 ${value.length} 项]`;
        }
        return value.map(shrink);
      }
      if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shrink(item)]));
      }
      return value;
    };
    const compacted = shrink(parsed);
    let serialized = JSON.stringify(compacted);
    if (serialized.length > HISTORY_TOOL_PREVIEW_CHARS * 2) {
      serialized = JSON.stringify({
        history_arguments_omitted: true,
        originalChars: raw.length,
        keys: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed).slice(0, 20) : [],
      });
    }
    return serialized;
  }

  function compactToolResultForHistory(name, result, fullDetail, options = {}) {
    if (name === "take_screenshot" && typeof result === "string" && result.includes("__screenshot")) {
      try {
        const meta = JSON.parse(result);
        if (!fullDetail) return `[历史页面截图 ${meta.width}×${meta.height}（${meta.area}）已省略]`;
        if (meta.__visionText != null) {
          return `[页面截图 ${meta.width}×${meta.height}（${meta.area}）视觉解读]\n${String(meta.__visionText).slice(0, 2000)}`;
        }
        if (meta.thumbUrl && !options.apiNoVision) {
          return [
            { type: "text", text: `[截图缩略图 ${meta.width}×${meta.height}（${meta.area}）]` },
            { type: "image_url", image_url: { url: meta.thumbUrl } },
          ];
        }
        return `[截图缩略图 ${meta.width}×${meta.height}（${meta.area}）（图片已省略）]`;
      } catch (e) {}
    }
    if (fullDetail) return result;
    const serialized = typeof result === "string" ? result : JSON.stringify(result);
    const text = serialized == null ? "" : serialized;
    if (text.length <= HISTORY_TOOL_PREVIEW_CHARS) return typeof result === "string" ? result : text;
    if (PAGE_STATE_TOOLS.has(name)) {
      return "[历史页面状态已过期，如需最新状态请重新调用 page_snapshot]";
    }
    let fields = "";
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        fields = `，顶层字段：${Object.keys(parsed).slice(0, 12).join(", ")}`;
      }
    } catch (e) {}
    return `[历史工具结果已省略（${name}，原 ${text.length} 字符${fields}），需要时重新调用或从会话产物读取]`;
  }

  function estimateApiMessageList(messages) {
    let total = 0;
    for (const message of messages) {
      total += estimateTokens(message.content || "");
      if (message.tool_calls) total += estimateTokens(JSON.stringify(message.tool_calls));
    }
    return total;
  }

  // 把完整 transcript 投影成模型视图：摘要是 user 上下文；最近 assistant API rounds 在 token
  // 预算内保留完整工具细节，超出预算的旧 rounds 保留调用/结果配对但缩成可重跑占位。
  // create_file 是不可重放的产物调用：历史中若继续伪装成合法 tool_call，正文占位符会被模型
  // 学习并复制到下一次真实调用。故无论新旧，一律转成普通产物摘要；完整正文仍只留在 transcript 附件。
  function projectHistoryMessages(messages, detailTokenBudget, options = {}) {
    const source = Array.isArray(messages) ? messages : [];
    const projected = new Array(source.length);
    let remaining = Math.max(0, Number(detailTokenBudget) || 0);
    let allowFullDetail = true;

    const summarizeHistoricalFile = (tc) => {
      let args = null;
      let result = null;
      try {
        args = JSON.parse(String(tc.arguments || "{}"));
      } catch (e) {}
      try {
        result = typeof tc.result === "string" ? JSON.parse(tc.result) : tc.result;
      } catch (e) {}
      const filename = String((result && result.filename) || (args && args.filename) || "未命名文件").trim();
      if (result && result.ok && result.__file) {
        const declaredSize = Number(result.size);
        const size = Number.isFinite(declaredSize) && declaredSize >= 0
          ? declaredSize
          : String(result.content || "").length;
        return `[历史产物] 已生成文件 ${filename}（${size} 字符）。正文未提供给模型；用户仍可从会话附件下载。如需基于正文继续处理，必须重新获取原始数据。`;
      }
      const error = result && result.error ? `：${String(result.error).slice(0, 300)}` : "：未生成可用文件";
      return `[历史文件操作未完成] ${filename}${error}`;
    };

    const projectAssistant = (message, fullDetail) => {
      if (!message.content && !(message.toolCalls && message.toolCalls.length)) return [];
      const calls = message.toolCalls || [];
      const fileCalls = calls.filter((tc) => tc.name === "create_file");
      const retainedCalls = calls.filter((tc) => tc.name !== "create_file");
      const contentParts = [];
      if (message.content) contentParts.push(message.content);
      for (const tc of fileCalls) contentParts.push(summarizeHistoricalFile(tc));
      const assistant = { role: "assistant", content: contentParts.length ? contentParts.join("\n\n") : null };
      const out = [assistant];
      if (!retainedCalls.length) return out;
      assistant.tool_calls = retainedCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: {
          name: tc.name,
          arguments: compactToolArgumentsForHistory(tc.arguments, fullDetail),
        },
      }));
      for (const tc of retainedCalls) {
        out.push({
          role: "tool",
          tool_call_id: tc.id,
          content: compactToolResultForHistory(tc.name, tc.result, fullDetail, options),
        });
      }
      return out;
    };

    for (let i = source.length - 1; i >= 0; i--) {
      const message = source[i];
      let chosen;
      if (message.role === "summary") {
        chosen = [
          {
            role: "user",
            content:
              `<conversation_summary>\n${String(message.content || "")}\n</conversation_summary>\n` +
              "以上是较早对话的压缩摘要，仅作历史上下文；后续原始消息和用户最新要求优先。",
          },
        ];
      } else if (message.role === "user") {
        chosen = [{ role: "user", content: message.content }];
      } else if (message.role === "assistant") {
        const full = projectAssistant(message, true);
        const compact = projectAssistant(message, false);
        const fullTokens = estimateApiMessageList(full);
        if (allowFullDetail && fullTokens <= remaining) {
          chosen = full;
        } else {
          chosen = compact;
          allowFullDetail = false;
        }
      } else {
        chosen = [];
      }
      projected[i] = chosen;
      remaining = Math.max(0, remaining - estimateApiMessageList(chosen));
    }
    return projected.flat();
  }

  function buildRecentHistoryTail(messages, startIdx) {
    const source = Array.isArray(messages) ? messages : [];
    const start = Math.max(0, Math.min(Number(startIdx) || 0, source.length));
    const tail = source.slice(start);
    if (!tail.length || tail[0].role !== "assistant") return tail;
    for (let i = start - 1; i >= 0; i--) {
      if (source[i].role === "user") return [source[i], ...tail];
    }
    return tail;
  }

  function findRecentHistorySplit(messages, tokenBudget) {
    const source = Array.isArray(messages) ? messages : [];
    if (source.length < 2) return 0;
    const budget = Math.max(1, Number(tokenBudget) || RECENT_HISTORY_MAX_TOKENS);
    if (estimateApiMessageList(projectHistoryMessages(source, budget, { apiNoVision: true })) <= budget) return 0;
    let best = -1;
    for (let i = source.length - 1; i >= 1; i--) {
      if (source[i].role !== "user" && source[i].role !== "assistant") continue;
      const tail = buildRecentHistoryTail(source, i);
      const tokens = estimateApiMessageList(projectHistoryMessages(tail, budget, { apiNoVision: true }));
      if (tokens <= budget) best = i;
      else if (best !== -1) break;
    }
    if (best !== -1) return best;
    for (let i = source.length - 1; i >= 1; i--) {
      if (source[i].role === "user" || source[i].role === "assistant") return i;
    }
    return 0;
  }

  function getActiveHistoryMessages(conv) {
    const messages = Array.isArray(conv && conv.messages) ? conv.messages : [];
    const contextSummary = conv && conv.contextSummary;
    if (contextSummary && contextSummary.content && contextSummary.tailStartId) {
      const tailStart = messages.findIndex((message) => message.id === contextSummary.tailStartId);
      if (tailStart !== -1) {
        const tail = messages.slice(tailStart).filter((message) => message.role !== "summary");
        const active = [
          {
            id: `context_${contextSummary.createdAt || 0}`,
            role: "summary",
            content: contextSummary.content,
            ts: contextSummary.createdAt || 0,
          },
        ];
        if (contextSummary.anchorUserId) {
          const anchor = messages.find((message) => message.id === contextSummary.anchorUserId);
          if (anchor && !tail.some((message) => message.id === anchor.id)) active.push(anchor);
        }
        return [...active, ...tail];
      }
    }
    const legacySummary = messages.findIndex((message) => message.role === "summary");
    return legacySummary === -1 ? messages : messages.slice(legacySummary);
  }

  // 页面环境状态只在 API 请求边界附加，绝不写入 canonical transcript。
  // 显式传 selection（含 null）用于 Inline 捕获打开时的选区；无参数时读取主面板当前选区。
  function buildEnvironmentMessages(selection) {
    const sel = arguments.length ? selection : getActiveSelection();
    const out = [];
    if (sel) {
      out.push({
        role: "user",
        content: `<system-reminder>用户当前在页面上选中了以下内容（环境状态提示，非用户消息）：\n「${sel.text}」${
          sel.elInfo ? `\n所在元素：<${sel.elInfo.tag}> ${sel.elInfo.text}` : ""
        }</system-reminder>`,
      });
    }
    const pageAnns = getAnnotations().filter(isAnnForThisPage).filter((a) => a.text);
    if (pageAnns.length) {
      const hlLines = pageAnns.slice(-20).map((a) => {
        let line = `「${truncateText(a.text, 60)}」（${a.color}）`;
        if (a.note) line += ` 注释：${truncateText(a.note, 100)}`;
        return line;
      });
      out.push({
        role: "user",
        content: `<system-reminder>用户在本页有以下高亮标注（环境状态提示，非用户消息，供参考）：\n${hlLines.join("\n")}${
          pageAnns.length > 20 ? `\n…等 ${pageAnns.length} 条` : ""
        }</system-reminder>`,
      });
    }
    return out;
  }

  // 主面板与 Inline 共用的唯一历史投影入口。conversation 始终保持富结构消息；
  // assistant/tool 的 API 展开只存在于返回值中。
  function buildAgentApiMessages(conversation, options = {}) {
    if (!conversation) return [];
    const ctxWin = resolveContextWindow(chatSettings.contextWindow);
    const environmentMessages = options.environmentMessages === undefined
      ? buildEnvironmentMessages()
      : options.environmentMessages;
    return [
      {
        role: "system",
        content: buildSystemPrompt(options.toolConvId || activeConvId, options.systemPromptExtra || ""),
      },
      ...projectHistoryMessages(
        getActiveHistoryMessages(conversation),
        resolveRecentHistoryBudget(ctxWin),
        { apiNoVision }
      ),
      ...(Array.isArray(environmentMessages) ? environmentMessages : []),
    ];
  }

  function historyToApiMessages(convId = activeConvId) {
    const conv = convData.conversations[convId];
    return buildAgentApiMessages(conv, { toolConvId: convId });
  }
  // 消息内容转纯文本：多模态数组（截图）只取 text 块、图片标记为 [图片]，避免 base64 进摘要浪费 token
  function contentToText(c) {
    if (Array.isArray(c)) {
      return c
        .map((p) => (p && p.type === "image_url" ? "[图片]" : String(p && p.text != null ? p.text : "")))
        .join("\n");
    }
    return String(c == null ? "" : c);
  }
  // 把消息转成适合摘要的文本（工具调用折叠为 name(args)→result 摘要）
  function formatMsgForSummary(m) {
    if (m.role === "user") return `用户：${contentToText(m.content)}`;
    if (m.role === "summary") return `[历史摘要] ${contentToText(m.content)}`;
    if (m.role === "assistant") {
      const parts = [];
      if (m.reasoning) parts.push(`[思考] ${String(m.reasoning).slice(0, 500)}`);
      if (m.content) parts.push(m.content);
      if (m.toolCalls && m.toolCalls.length) {
        parts.push(
          m.toolCalls
            .map((tc) => {
              let r = contentToText(tc.result);
              // 截图结果只留元数据（去掉缩略图 base64）
              if (tc.name === "take_screenshot" && typeof tc.result === "string" && tc.result.includes("__screenshot")) {
                try {
                  const meta = JSON.parse(tc.result);
                  r = `[截图 ${meta.width}×${meta.height}（${meta.area}）]`;
                } catch (e) {}
              }
              return `${tc.name}(${String(tc.arguments || "").slice(0, 100)}) → ${r.slice(0, 300)}`;
            })
            .join("\n")
        );
      }
      return `助手：${parts.join("\n")}`;
    }
    return "";
  }
  // 9 段式摘要 prompt（借鉴 Claude Code compaction prompt，适配 web agent：含页面/元素操作）
  const SUMMARY_SYSTEM_PROMPT =
    "你是对话压缩助手。把以下对话压缩成结构化中文摘要，用以下结构输出：\n" +
    "1. 用户的最终目标与偏好\n" +
    "2. 关键技术概念与使用的工具\n" +
    "3. 涉及的页面与操作（页面 URL/状态、关键元素操作：点击/输入/拖拽/导航等）\n" +
    "4. 错误与修复（踩坑、失败重试、用户的纠正反馈）\n" +
    "5. 已解决的问题与进行中的排查\n" +
    "6. 所有用户消息（非工具结果的，理解意图演变）\n" +
    "7. 待办任务\n" +
    "8. 当前工作（压缩前正在做的具体事，含文件名/步骤）\n" +
    "9. 可选的下一步（若有，引用最近用户原话）\n" +
    "直接用摘要正文输出，不要前缀、不要 <analysis> 标签。";
  // 摘要输入主动截断：按 assistant 轮次分组，从最老组丢弃直到估算低于窗口 60%——
  // 保证摘要请求本身不超窗（借鉴 Claude Code truncateHeadForPTLRetry 的预判版，历史越大越不能一次全喂）
  function truncateSummaryInput(msgs, ctxWin) {
    const cap = Math.floor((ctxWin || 128000) * 0.6);
    const sizeOf = (list) => estimateTokens(list.map((m) => formatMsgForSummary(m)).join("\n"));
    if (sizeOf(msgs) <= cap) return msgs;
    const groups = groupMessagesByRounds(msgs);
    for (let i = 0; i < groups.length; i++) {
      const sliced = groups.slice(i).flat();
      if (sizeOf(sliced) <= cap) return sliced;
    }
    return groups[groups.length - 1] || msgs; // 全不满足时保留最老组（极端：单组仍超，交给 PTL 容错）
  }
  // 用 LLM 把一段消息压缩成摘要（不带 tools）；失败返回 null
  async function summarizeMessages(msgs, ctxWin) {
    let input = truncateSummaryInput(msgs, ctxWin);
    for (let attempt = 0; attempt < 3; attempt++) {
      const deltas = { content: "" };
      try {
        await streamCompletion(
          [
            { role: "system", content: SUMMARY_SYSTEM_PROMPT },
            ...input.map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: formatMsgForSummary(m) })),
          ],
          (delta) => {
            if (delta.content) deltas.content += delta.content;
          },
          undefined,
          { tools: null, maxRetries: 1 }
        );
      } catch (e) {
        console.warn("[web-assist] 摘要失败:", e.message);
        // PTL 容错：摘要请求本身超窗（prompt too long / context length）→ 按轮次分组截掉最老 20% 重试（借鉴 Claude Code）
        if (attempt < 2 && /prompt|too long|context.{0,20}(exceed|length|limit)|maximum|token/i.test(String(e.message || ""))) {
          const groups = groupMessagesByRounds(input);
          if (groups.length > 1) {
            input = groups.slice(Math.max(1, Math.floor(groups.length * 0.2))).flat();
            continue;
          }
        }
        return null;
      }
      const s = deltas.content.trim();
      return s || null;
    }
    return null;
  }
  // 非破坏性压缩：完整 transcript 留在 conv.messages 供 UI/附件/备份使用；只更新模型侧摘要边界。
  // 尾部按 token + assistant API round 选择；若从 assistant 开始，额外保留所属 user 请求作 anchor。
  async function compactAgentHistory(conversation, persist, ctxWin, tailBudget) {
    if (!conversation) return { ok: false };
    const msgs = getActiveHistoryMessages(conversation);
    const budget = Number(tailBudget) || resolveRecentHistoryBudget(ctxWin);
    const splitIdx = findRecentHistorySplit(msgs, budget);
    if (splitIdx <= 0) return { ok: false };
    const toCompress = msgs.slice(0, splitIdx);
    if (!toCompress.length) return { ok: false };
    const tail = buildRecentHistoryTail(msgs, splitIdx);
    const tailStart = msgs[splitIdx];
    if (!tailStart || !tailStart.id) return { ok: false };
    const before = estimateTokens(toCompress.map((m) => formatMsgForSummary(m)).join("\n"));
    const summary = await summarizeMessages(toCompress, ctxWin);
    if (!summary) return { ok: false };
    const now = Date.now();
    const anchor = tail[0] && tail[0].role === "user" && tail[0].id !== tailStart.id ? tail[0] : null;
    conversation.contextSummary = {
      content: summary,
      tailStartId: tailStart.id,
      anchorUserId: anchor ? anchor.id : null,
      createdAt: now,
    };
    conversation.updatedAt = now;
    if (persist) persist();
    return {
      ok: true,
      before,
      after: estimateApiMessageList(
        projectHistoryMessages(getActiveHistoryMessages(conversation), budget, { apiNoVision: true })
      ),
    };
  }

  async function compactHistory(convId = activeConvId, ctxWin, tailBudget) {
    return compactAgentHistory(convData.conversations[convId], saveConversations, ctxWin, tailBudget);
  }

  // 自动压缩后强制复检；仍超目标则继续压缩新的 active history，最多 MAX_COMPACT_PASSES 次。
  // 若静态 system/tools 已占满窗口或摘要无进一步收益，检测无进展后停止，避免每轮死循环。
  async function compactAgentHistoryToTarget(conversation, persist, buildApiMessages, ctxWin, threshold) {
    let totalBefore = estimateApiMessages(buildApiMessages());
    let current = totalBefore;
    let latest = null;
    let passes = 0;
    while (current > threshold && passes < MAX_COMPACT_PASSES) {
      const result = await compactAgentHistory(conversation, persist, ctxWin);
      if (!result.ok) break;
      latest = result;
      passes++;
      const next = estimateApiMessages(buildApiMessages());
      if (next >= current) {
        current = next;
        break;
      }
      current = next;
    }
    return {
      ok: !!latest,
      withinTarget: current <= threshold,
      passes,
      totalBefore,
      totalAfter: current,
      before: latest ? latest.before : 0,
      after: latest ? latest.after : 0,
    };
  }
  async function compactHistoryToTarget(convId, ctxWin, threshold) {
    const conversation = convData.conversations[convId];
    return compactAgentHistoryToTarget(
      conversation,
      saveConversations,
      () => historyToApiMessages(convId),
      ctxWin,
      threshold
    );
  }
  // ---------- 用量统计：轮次 / 上下文 / 累计 token / 单轮耗时（设置「显示用量总览」开启后展示） ----------
  function fmtTokens(n) {
    n = Math.max(0, n || 0);
    if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
    if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
    return String(n);
  }
  function fmtLatency(ms) {
    if (ms >= 1000) return (ms / 1000).toFixed(1) + "s";
    return Math.round(ms) + "ms";
  }
  // 每轮 LLM 完成回调：共享统计写入会话；Shell 决定持久化与是否展示。
  function recordAgentTurn(conversation, st, usage, latencyMs, persist, onUpdated) {
    if (!conversation || !st) return;
    st.turns = (st.turns || 0) + 1;
    if (usage) {
      st.totalTokens = (st.totalTokens || 0) + (usage.total_tokens || 0);
      if (usage.prompt_tokens != null) st.lastPromptTokens = usage.prompt_tokens;
    }
    if (latencyMs != null) st.lastLatencyMs = latencyMs;
    conversation.stats = {
      turns: st.turns,
      totalTokens: st.totalTokens,
      lastPromptTokens: st.lastPromptTokens,
      lastLatencyMs: st.lastLatencyMs,
    };
    if (persist) persist();
    if (onUpdated) onUpdated();
  }
  function recordTurn(convId, usage, latencyMs) {
    recordAgentTurn(convData.conversations[convId], getState(convId), usage, latencyMs, saveConversations, updateStatsBar);
  }
  // 刷新输入框上方的用量总览条（开关关闭时不显示）
  function updateStatsBar() {
    const bar = document.getElementById("pc-stats-bar");
    if (!bar) return;
    const on = !!chatSettings.showUsageStats;
    bar.classList.toggle("show", on);
    if (!on) return;
    const st = getState(activeConvId);
    const maxTurns = Math.max(1, parseInt(chatSettings.maxTurns, 10) || 500);
    const ctxWin = resolveContextWindow(chatSettings.contextWindow);
    const turns = st.turns || 0;
    const prompt = st.lastPromptTokens || 0;
    const total = st.totalTokens || 0;
    const lat = st.lastLatencyMs || 0;
    bar.innerHTML =
      `<span class="pc-stat">轮次 <b>${turns}/${maxTurns}</b></span>` +
      `<span class="pc-stat">上下文 <b>${fmtTokens(prompt)}/${fmtTokens(ctxWin)}</b></span>` +
      `<span class="pc-stat">累计 <b>${fmtTokens(total)} tok</b></span>` +
      (lat ? `<span class="pc-stat">上轮 <b>${fmtLatency(lat)}</b></span>` : "");
  }

  async function runAgentCore(runtime) {
    const conversation = runtime.conversation;
    const state = runtime.state;
    const apiMessages = runtime.apiMessages;
    const view = runtime.view;
    const controller = state.controller;
    const persist = runtime.persist || (() => {});
    const onToolActivity = runtime.onToolActivity || (() => {});
    let lastAssistant = null;
    let lastDeltas = null;
    let outcome = "success";

    const rollbackEmptyAssistant = (message) => {
      if (!message || message.content || message.reasoning || (message.toolCalls && message.toolCalls.length)) return;
      const index = conversation.messages.indexOf(message);
      if (index !== -1) conversation.messages.splice(index, 1);
      if (state.assistantNode && state.assistantMsg === message) {
        state.assistantNode.wrap.remove();
        state.assistantNode = null;
        state.assistantMsg = null;
      }
    };

    try {
      for (let iter = 0; iter < MAX_TOOL_ITERATIONS; iter++) {
        if (controller.signal.aborted) break;
        const assistant = {
          id: uid("m_"),
          role: "assistant",
          content: "",
          reasoning: "",
          toolCalls: [],
          ts: Date.now(),
        };
        conversation.messages.push(assistant);
        const deltas = { reasoning: "", content: "", toolCalls: {} };
        lastAssistant = assistant;
        lastDeltas = deltas;
        let slotCreated = false;
        const ensureSlot = () => {
          if (slotCreated) return;
          slotCreated = true;
          view.createAssistantSlot(assistant);
        };
        let status = "";
        injectPendingSteers(runtime.sessionId, state, apiMessages);
        await streamCompletion(
          apiMessages,
          (delta) => {
            if (delta.reasoning_content) {
              ensureSlot();
              deltas.reasoning += delta.reasoning_content;
              view.updateThinking(deltas.reasoning);
            }
            if (delta.content) {
              ensureSlot();
              if (status !== "生成中…") {
                status = "生成中…";
                view.setStatus(status);
              }
              deltas.content += delta.content;
              view.updateContent(deltas.content);
            }
            if (delta.tool_calls) {
              ensureSlot();
              for (const tc of delta.tool_calls) {
                const index = tc.index || 0;
                deltas.toolCalls[index] = deltas.toolCalls[index] || { id: tc.id, name: "", arguments: "" };
                if (tc.id) deltas.toolCalls[index].id = tc.id;
                if (tc.function && tc.function.name) deltas.toolCalls[index].name += tc.function.name;
                if (tc.function && tc.function.arguments) deltas.toolCalls[index].arguments += tc.function.arguments;
              }
            }
            assistant.reasoning = deltas.reasoning;
            assistant.content = deltas.content;
            assistant.toolCalls = Object.values(deltas.toolCalls).map((tc) => ({
              id: tc.id || "",
              name: tc.name,
              arguments: tc.arguments,
              result: "",
            }));
            conversation.updatedAt = Date.now();
            persist();
          },
          controller.signal,
          { onDone: runtime.onTurn }
        );
        const toolCalls = Object.values(deltas.toolCalls).map((tc) => ({ ...tc, id: tc.id || uid("tc_") }));
        assistant.reasoning = deltas.reasoning;
        assistant.content = deltas.content;
        assistant.toolCalls = toolCalls.map((tc) => ({
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
          result: "",
        }));
        if (!toolCalls.length) {
          if (!deltas.content && !deltas.reasoning) {
            rollbackEmptyAssistant(assistant);
            view.finalizeAssistant(state.assistantMsg);
            view.appendSystem("助手未返回任何内容——请查看浏览器控制台 [web-assist] 日志。");
          } else if (slotCreated) {
            view.finalizeAssistant(assistant);
          }
          break;
        }
        view.setStatus("执行工具…");
        apiMessages.push({
          role: "assistant",
          content: deltas.content || null,
          tool_calls: toolCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: tc.arguments },
          })),
        });
        for (let index = 0; index < toolCalls.length; index++) {
          if (controller.signal.aborted) break;
          onToolActivity();
          const tc = toolCalls[index];
          let args = {};
          try {
            args = JSON.parse(tc.arguments || "{}");
          } catch (e) {
            args = { error: "invalid_json_arguments", raw: tc.arguments };
          }
          let result;
          let duration = 0;
          const impl = findToolImpl(tc.name);
          if (!impl) {
            result = { ok: false, error: `未知工具: ${tc.name}` };
          } else {
            const startedAt = Date.now();
            try {
              result = await withRunCtx({ convId: runtime.toolConvId, signal: controller.signal }, () =>
                withToolTimeout(impl(args), tc.name, controller.signal)
              );
            } catch (e) {
              result = { ok: false, error: `工具执行异常: ${e.message}` };
            }
            duration = Date.now() - startedAt;
          }
          const resultString = toolResultString(result);
          assistant.toolCalls[index].result = resultString;
          view.renderToolCall(
            tc,
            resultString,
            duration,
            (result && result.__screenshot && result.dataUrl) || null
          );
          apiMessages.push({ role: "tool", tool_call_id: tc.id, content: toolResultForApi(result) });
          conversation.updatedAt = Date.now();
          persist();
          onToolActivity();
        }
        if (iter === MAX_TOOL_ITERATIONS - 1) {
          view.appendSystem("已达到最大工具调用轮数，停止执行。");
          view.finalizeAssistant(assistant);
          break;
        }
      }
      if (controller.signal.aborted && state.assistantNode) {
        view.finalizeAssistant(state.assistantMsg);
        view.setStatus("已停止");
      }
    } catch (error) {
      if (lastAssistant && lastDeltas) {
        lastAssistant.content = lastDeltas.content;
        lastAssistant.reasoning = lastDeltas.reasoning;
      }
      rollbackEmptyAssistant(lastAssistant);
      view.finalizeAssistant(state.assistantMsg);
      if (controller.signal.aborted) {
        view.setStatus("已停止");
        outcome = "aborted";
      } else {
        outcome = "error";
        console.error("[web-assist] 请求失败:", error);
        notify(`请求失败：${error.message}`, "error");
        view.appendSystem(`请求失败：${error.message}`);
      }
    }
    if (controller.signal.aborted) outcome = "aborted";
    persist();
    return { outcome };
  }

  async function runAgent(convId, userText, opts = {}) {
    const st = getState(convId);
    if (st.streaming) return;
    resetRunFields(st); // 入口重置运行态（防御：上一轮非 finally 路径残留）
    const conv = convData.conversations[convId];
    if (!conv) return;
    const userMsg = opts.userMsg || { id: uid("m_"), role: "user", content: userText, ts: Date.now() };
    conv.updatedAt = Date.now();
    // 用户主动发送：恢复滚底跟随（此前滚离底部暂停了流式跟随，发送新消息应强制回到底部看到新内容）
    getState(convId).scrollPaused = false;
    if (!opts.userMsg) {
      conv.messages.push(userMsg);
      renderMessage(userMsg, convId);
    }
    // 后台会话发起运行时不抢前台标题（前台标题由切标签维护）
    const titleEl = document.getElementById("pc-title");
    if (titleEl && convId === activeConvId) titleEl.textContent = conv.title;
    if (!chatSettings.apiBase || !chatSettings.apiKey || !chatSettings.model) {
      loadSettings();
    }
    if (!chatSettings.apiBase || !chatSettings.apiKey || !chatSettings.model) {
      appendSystem("尚未配置 LLM，请先在设置中填写 apiBase / apiKey / model。", convId);
      openSettings();
      saveConversations();
      return;
    }
    st.streaming = true;
    updateSendBtn();
    refreshConvBadge(convId); // 标签状态点：运行中
    setFabLoading(); // FAB 忙碌标识（面板最小化后仍显示转圈；计数：任一会话运行即转）
    const needsTitle = conv.title === "新对话" && !opts.userMsg; // 首轮对话：结束后触发 LLM 轻量命名（转向兜底重跑复用消息，不再重复命名）
    let apiMessages = historyToApiMessages(convId);
    // 自动压缩：有效窗口按模型推断（用户显式设置优先），超过窗口 80% 触发压缩，信息以摘要保留
    const ctxWin = resolveContextWindow(chatSettings.contextWindow);
    const compactThreshold = Math.floor(ctxWin * COMPACT_RATIO);
    if (!st.compacting && estimateApiMessages(apiMessages) > compactThreshold) {
      appendSystem("⏳ 对话较长，正在自动压缩历史…", convId);
      st.compacting = true;
      const compactRes = await compactHistoryToTarget(convId, ctxWin, compactThreshold);
      st.compacting = false;
      if (compactRes.ok) {
        apiMessages = historyToApiMessages(convId);
        appendSystem(
          `${compactRes.withinTarget ? "✅" : "⚠️"} 历史已压缩（完整记录仍保留，模型上下文 ${compactRes.totalBefore} → ${compactRes.totalAfter} token` +
            `${compactRes.passes > 1 ? `，复检 ${compactRes.passes} 次` : ""}）。`,
          convId
        );
      } else {
        appendSystem("自动压缩失败，继续使用原始历史。", convId);
      }
    }
    st.controller = new AbortController();
    const controller = st.controller;
    let tabRunOutcome = "success";
    try {
      const result = await runAgentCore({
        sessionId: convId,
        toolConvId: convId,
        conversation: conv,
        state: st,
        apiMessages,
        view: {
          createAssistantSlot: (message) => createAssistantSlot(convId, message),
          updateThinking: (text) => updateThinking(convId, text),
          updateContent: (text) => updateContent(convId, text),
          setStatus: (text) => setStatus(convId, text),
          renderToolCall: (tc, resultStr, duration, shotDataUrl) =>
            renderToolCall(convId, tc, resultStr, duration, shotDataUrl),
          finalizeAssistant: (message) => finalizeAssistant(convId, message),
          appendSystem: (text) => appendSystem(text, convId),
        },
        persist: saveConversations,
        onTurn: (usage, latencyMs) => recordTurn(convId, usage, latencyMs),
        onToolActivity: noteTabFaviconActivity,
      });
      tabRunOutcome = result.outcome;
    } finally {
      if (controller.signal.aborted) tabRunOutcome = "aborted";
      resetRunFields(st);
      updateSendBtn();
      setFabLoading(); // 请求结束（含停止/失败），全部会话停后 FAB 转圈消失
      saveConversations();
      if (convData.conversations[convId]) drainUnconsumedSteers(convId); // 会话可能已被删除，避免 getState 重建僵尸条目
      if (needsTitle) nameConversation(convId); // fire-and-forget：首轮对话结束后 LLM 轻量命名标题（不阻塞主流程）
      // 后台完成标记：本会话后台跑完且用户正看着别的会话 → 列表徽标「已完成」提示（点击/切回消除）
      if (!st.streaming && convId !== activeConvId) st.finishedUnseen = true;
      refreshConvBadge(convId); // 标签状态点：运行中 / 已完成
      // 后台 tab 结果提示：成功/失败分色；停止不误报完成。转向兜底已启动新 run 时继续保持运行态。
      if (!st.streaming && !(st.steerPending && st.steerPending.length)) reportTabRunOutcome(tabRunOutcome);
    }
  }
  // 首轮对话后的轻量命名：基于第一条用户消息 + 首条助手回复，用 LLM 生成简短标题。
  // 不 await（fire-and-forget），失败静默保留「新对话」；成功后同步面板标题与会话列表。
  async function nameConversation(convId) {
    const conv = convData.conversations[convId];
    if (!conv || conv.title !== "新对话") return;
    const firstUser = conv.messages.find((m) => m.role === "user");
    const firstAsst = conv.messages.find((m) => m.role === "assistant" && (m.content || ""));
    if (!firstUser) return;
    const excerpt =
      `用户：${truncateText(String(firstUser.content), 200)}\n` +
      (firstAsst ? `助手：${truncateText(String(firstAsst.content), 200)}` : "");
    const deltas = { content: "" };
    try {
      await streamCompletion(
        [
          {
            role: "system",
            content:
              "你是对话标题命名助手。根据对话内容给这个对话起一个简短贴切的标题：15 字以内，直接输出标题本身，不要引号、标点、编号或任何前缀。",
          },
          { role: "user", content: excerpt },
        ],
        (delta) => {
          if (delta.content) deltas.content += delta.content;
        },
        undefined,
        { tools: null, maxRetries: 1 }
      );
    } catch (e) {
      return; // 命名失败静默（保留「新对话」，用户可自行命名）
    }
    const name = String(deltas.content || "")
      .replace(/[「」"'""''。.！!？?\n]/g, "")
      .trim()
      .slice(0, 40);
    if (!name || !convData.conversations[convId]) return; // 会话可能已删除
    conv.title = name;
    conv.updatedAt = Date.now();
    saveConversations();
    const titleEl = document.getElementById("pc-title");
    if (titleEl && convId === activeConvId) titleEl.textContent = name;
    renderConvList(); // 列表标题实时刷新
  }

  // ---------- H. Markdown 渲染 (XSS 安全) ----------
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[c]);
  }
  function sanitizeHref(h) {
    const t = String(h || "").trim();
    return /^(https?:|mailto:|magnet:)/i.test(t) || t.startsWith("/") ? t : "#";
  }
  function renderInline(s) {
    let t = escapeHtml(s);
    t = t.replace(/`([^`]+)`/g, "<code>$1</code>");
    t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    t = t.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    t = t.replace(
      /\[([^\]]+)\]\(([^)\s]+)\)/g,
      (m, txt, url) => `<a href="${escapeHtml(sanitizeHref(url))}" target="_blank" rel="noopener">${txt}</a>`
    );
    return t;
  }
  const _mdCache = new Map(); // renderMarkdown 结果缓存：同 content 不重复解析（全量重渲历史时纯 JS 耗时的大头）
  const MD_CACHE_MAX = 300; // 上限兜底，防长会话内存膨胀
  function renderMarkdown(text) {
    if (!text) return "";
    const hit = _mdCache.get(text);
    if (hit !== undefined) return hit;
    const html = mdRenderImpl(text);
    _mdCache.set(text, html);
    if (_mdCache.size > MD_CACHE_MAX) {
      const oldest = _mdCache.keys().next().value; // 删最旧一条（Map 迭代序 = 插入序）
      if (oldest !== undefined) _mdCache.delete(oldest);
    }
    return html;
  }
  function mdRenderImpl(text) {
    if (!text) return "";
    const lines = String(text).split(/\r?\n/);
    const out = [];
    let inCode = false;
    let codeBuf = [];
    let listType = null;
    let inPara = false;
    const closePara = () => {
      if (inPara) {
        out.push("</p>");
        inPara = false;
      }
    };
    const closeList = () => {
      if (listType) {
        out.push(listType === "ul" ? "</ul>" : "</ol>");
        listType = null;
      }
    };
    for (const raw of lines) {
      const line = raw.trim();
      if (line.startsWith("```")) {
        if (inCode) {
          out.push(`<pre><code>${codeBuf.join("\n")}</code></pre>`);
          inCode = false;
          codeBuf = [];
        } else {
          closePara();
          closeList();
          inCode = true;
        }
        continue;
      }
      if (inCode) {
        codeBuf.push(escapeHtml(raw));
        continue;
      }
      if (!line) {
        closePara();
        closeList();
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        closePara();
        closeList();
        const lv = h[1].length;
        out.push(`<h${lv}>${renderInline(h[2])}</h${lv}>`);
        continue;
      }
      const bq = /^>\s?(.*)$/.exec(line);
      if (bq) {
        closePara();
        closeList();
        out.push(`<blockquote>${renderInline(bq[1])}</blockquote>`);
        continue;
      }
      const ul = /^[-*+]\s+(.*)$/.exec(line);
      if (ul) {
        closePara();
        if (listType !== "ul") {
          closeList();
          out.push("<ul>");
          listType = "ul";
        }
        out.push(`<li>${renderInline(ul[1])}</li>`);
        continue;
      }
      const ol = /^\d+[.)]\s+(.*)$/.exec(line);
      if (ol) {
        closePara();
        if (listType !== "ol") {
          closeList();
          out.push("<ol>");
          listType = "ol";
        }
        out.push(`<li>${renderInline(ol[1])}</li>`);
        continue;
      }
      closeList();
      if (!inPara) {
        out.push("<p>");
        inPara = true;
      }
      out.push(renderInline(line) + "<br>");
    }
    if (inCode) out.push(`<pre><code>${codeBuf.join("\n")}</code></pre>`);
    closePara();
    closeList();
    return out.join("").replace(/<br><\/p>/g, "</p>");
  }

  // ---------- I. UI / DOM / CSS ----------
  function el(tag, cls) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    return n;
  }
  const PC_ICONS = {
    edit: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>',
    eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
    copy: '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    refresh: '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
    check: '<polyline points="20 6 9 17 4 12"/>',
    x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    archive:
      '<polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/>',
    down: '<polyline points="6 9 12 15 18 9"/>',
    volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
    menu: '<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/>',
    plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    settings:
      '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    highlight: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
    messageSquare: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    chat: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>',
    trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    promote: '<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>',
    minimize: '<line x1="5" y1="12" x2="19" y2="12"/>',
    fork: '<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
    sparkles: '<path d="m12 3-1.2 3.1a3 3 0 0 1-1.7 1.7L6 9l3.1 1.2a3 3 0 0 1 1.7 1.7L12 15l1.2-3.1a3 3 0 0 1 1.7-1.7L18 9l-3.1-1.2a3 3 0 0 1-1.7-1.7L12 3Z"/><path d="m5 3-.4 1.1a1.5 1.5 0 0 1-.9.9L3 5.3l.7.3a1.5 1.5 0 0 1 .9.9L5 7.6l.4-1.1a1.5 1.5 0 0 1 .9-.9l.7-.3-.7-.3a1.5 1.5 0 0 1-.9-.9L5 3Z"/><path d="m19 15-.6 1.5a2 2 0 0 1-1.1 1.1l-1.5.6 1.5.6a2 2 0 0 1 1.1 1.1l.6 1.5.6-1.5a2 2 0 0 1 1.1-1.1l1.5-.6-1.5-.6a2 2 0 0 1-1.1-1.1L19 15Z"/>',
    cube: '<path d="m21 16-9 5-9-5V8l9-5 9 5v8Z"/><path d="m3.3 7.7 8.7 5 8.7-5M12 22V12.7"/>',
    keyboard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M14 13h4M7 16h10"/>',
    puzzle: '<path d="M8.5 2a2.5 2.5 0 1 0 5 0H17a2 2 0 0 1 2 2v3.5a2.5 2.5 0 1 1 0 5V16a2 2 0 0 1-2 2h-3.5a2.5 2.5 0 1 1-5 0H5a2 2 0 0 1-2-2v-3.5a2.5 2.5 0 1 0 0-5V4a2 2 0 0 1 2-2h3.5Z"/>',
    server: '<rect x="3" y="3" width="18" height="6" rx="2"/><rect x="3" y="15" width="18" height="6" rx="2"/><path d="M7 6h.01M7 18h.01M11 6h6M11 18h6"/>',
    cloud: '<path d="M17.5 19H6a4 4 0 0 1-.5-8 6.5 6.5 0 0 1 12.4-1.7A4.8 4.8 0 0 1 17.5 19Z"/>',
  };
  function svgIcon(name) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${PC_ICONS[name] || ""}</svg>`;
  }
  function makeActBtn(icon, title, onClick) {
    const b = el("button", "pc-act-btn");
    b.title = title;
    b.innerHTML = svgIcon(icon);
    b.addEventListener("click", () => onClick(b));
    return b;
  }
  async function copyText(text, btn) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch (e2) {}
      document.body.removeChild(ta);
    }
    btn.classList.add("pc-copied");
    const old = btn.innerHTML;
    btn.innerHTML = svgIcon("check");
    window.setTimeout(() => {
      btn.innerHTML = old;
      btn.classList.remove("pc-copied");
    }, 1200);
  }
  function injectStyle() {
    // 脚本重载自愈：Tampermonkey 保存重载（不刷新页面）时旧 style 标签仍存在，直接 return
    // 会让本次新增的 CSS 永不生效——统一复用/创建标签并每次覆盖最新样式（内容相同重写无副作用）
    let style = document.getElementById("webassist-style");
    if (!style) {
      style = el("style");
      style.id = "webassist-style";
      // 挂 documentElement（html）而非 head：软导航（SPA / mkdocs instant）会替换 body/清理 head，
      // 挂在 head 的 <style> 可能被删 → 面板失去样式。挂 html 下脱离两者替换区，且 CSS 仍全局生效
      document.documentElement.appendChild(style);
    }
    const PANEL_CSS = `/* z-index 层级：root 3640 < fab/面板 3641 < 回到底部 3642 < 浮动 UI(选区条/标注浮条/气泡/inline对话) 3645 < 弹窗(设置/注释/工具管理) 3646 < 会话下拉 3647 < 确认弹窗 3648（多级弹框最终确认层：永远盖过其他弹窗/下拉，如 删除会话确认/设置关闭确认/工具配置丢弃确认）。toasts 挂 body 全局 2147483648；截图 lightbox 挂 body 全局 2147483647。 */
/* 动效 tokens（expo 缓动；只动 transform/opacity；退出快于入场）+ prefers-reduced-motion 全局降级 */
#webassist-root,#webassist-toasts{--wa-ease-out:cubic-bezier(.16,1,.3,1);--wa-ease-in:cubic-bezier(.7,0,.84,0);--wa-ease-in-out:cubic-bezier(.65,0,.35,1)}
@keyframes wa-fade-in{from{opacity:0}to{opacity:1}}
@keyframes wa-fade-up-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes wa-drop-in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
@keyframes wa-card-in{from{opacity:0;transform:translateY(14px) scale(.97)}to{opacity:1;transform:none}}
@keyframes wa-panel-in{from{opacity:0;transform:translateY(10px) scale(.97)}to{opacity:1;transform:none}}
@keyframes wa-panel-out{from{opacity:1;transform:none}to{opacity:0;transform:translateY(8px) scale(.97)}}
@keyframes wa-ov-in{from{opacity:0}to{opacity:1}}
@keyframes wa-ov-out{from{opacity:1}to{opacity:0}}
@keyframes wa-fab-in{from{opacity:0;transform:scale(.5) translateY(8px)}to{opacity:1;transform:none}}
@keyframes wa-pop-in{from{transform:scale(.5)}to{transform:scale(1)}}
@media (prefers-reduced-motion:reduce){
  #webassist-root *,#webassist-root *::before,#webassist-root *::after,
  #webassist-toasts *,#webassist-toasts *::before,#webassist-toasts *::after{
    animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important
  }
}
#webassist-root{--pc-bg:#ffffff;--pc-fg:#1f2937;--pc-muted:#6b7280;--pc-accent:#4f46e5;--pc-on-accent:#fff;--pc-accent-soft:rgba(79,70,229,.08);--pc-border:#e5e7eb;--pc-ai-bg:#f9fafb;--pc-code-bg:#f3f4f6;--pc-shadow:0 8px 32px rgba(0,0,0,.16);position:fixed;right:24px;bottom:24px;z-index:2147483640;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;font-size:14px;line-height:1.65;color:var(--pc-fg);-webkit-font-smoothing:antialiased}
#webassist-root input,#webassist-root textarea,#webassist-root select{box-sizing:border-box;min-width:0;max-width:100%;font-family:inherit;letter-spacing:0;text-transform:none}
#webassist-root textarea{overflow:auto}
#webassist-root button:focus-visible,#webassist-root input:focus-visible,#webassist-root textarea:focus-visible,#webassist-root select:focus-visible,#webassist-root [tabindex]:focus-visible{outline:2px solid var(--pc-accent);outline-offset:2px}
@media (prefers-color-scheme:dark){#webassist-root{--pc-bg:#1f2937;--pc-fg:#f3f4f6;--pc-muted:#9ca3af;--pc-accent:#818cf8;--pc-on-accent:#111827;--pc-accent-soft:rgba(129,140,248,.12);--pc-border:#374151;--pc-ai-bg:#111827;--pc-code-bg:#0b1220;--pc-shadow:0 8px 32px rgba(0,0,0,.5)}}
#webassist-fab{position:fixed;right:24px;bottom:calc(24px + env(safe-area-inset-bottom, 0px));width:54px;height:54px;border-radius:50%;border:none;background:var(--pc-accent);color:var(--pc-on-accent);display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:var(--pc-shadow);z-index:2147483641;transition:transform .15s var(--wa-ease-out),box-shadow .2s var(--wa-ease-out);animation:wa-fab-in .45s var(--wa-ease-out) both;touch-action:none;}
#webassist-fab:hover{transform:scale(1.06);box-shadow:0 10px 28px rgba(0,0,0,.22)}
#webassist-fab:active{transform:scale(.94)}
/* FAB 忙碌标识：请求进行中显示转圈（面板最小化后仍可见） */
.pc-fab-spinner{position:absolute;inset:5px;border:3px solid rgba(255,255,255,.28);border-top-color:#fff;border-radius:50%;animation:pc-spin .8s linear infinite;display:none;pointer-events:none}
#webassist-fab.pc-fab-busy svg{opacity:.3}
#webassist-fab.pc-fab-busy .pc-fab-spinner{display:block}
/* FAB 右上角自定义工具徽标（有自定义工具时显示，点击打开工具管理弹窗） */
#wa-tools-badge{position:absolute;top:-3px;right:-3px;width:18px;height:18px;border-radius:50%;background:var(--pc-accent);color:var(--pc-on-accent);display:none;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.3);z-index:2}
#wa-tools-badge.wa-badge-show{display:flex}
#wa-tools-badge svg{width:10px;height:10px}
#wa-tools-badge:hover{transform:scale(1.15)}
/* 自定义工具管理弹窗（FAB 徽标触发：查看列表 / 配置 JSON） */
.wa-tools-dialog-card{width:480px;max-width:calc(100vw - 48px)}
.wa-tools-tabs{display:flex;gap:8px;padding:12px 20px 0;flex:none}
.pc-tools-tab{display:inline-flex;align-items:center;gap:6px;background:none;border:1px solid var(--pc-border);color:var(--pc-muted);border-radius:8px;padding:6px 14px;cursor:pointer;font-size:12px;transition:border-color .15s,color .15s,background-color .15s}
.pc-tools-tabs{padding: 10px 0 0 20px;}
.pc-tools-tab svg{width:12px;height:12px}
.pc-tools-tab:hover{border-color:var(--pc-accent);color:var(--pc-accent)}
.pc-tools-tab.pc-active{background:var(--pc-accent-soft);border-color:var(--pc-accent);color:var(--pc-accent)}
.wa-tools-pane{display:flex;flex-direction:column;gap:8px}
.wa-tools-list{display:flex;flex-direction:column;gap:4px}
.wa-tools-item{display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid var(--pc-border);border-radius:8px;font-size:12px}
.wa-tools-item-name{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-weight:600;flex:none}
.wa-tools-item-desc{flex:1;min-width:0;color:var(--pc-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wa-tools-item-scope{flex:none;font-size:10px;padding:1px 6px;border-radius:10px;background:var(--pc-accent-soft);color:var(--pc-accent)}
.wa-tools-item-scope.wa-scope-global{background:rgba(34,197,94,.12);color:#22c55e}
.wa-tools-empty{text-align:center;color:var(--pc-muted);font-size:12px;padding:16px 0}
#webassist-panel{position:fixed;right:24px;bottom:90px;box-sizing:border-box;width:400px;max-width:calc(100vw - 48px);height:min(70vh,640px);background:var(--pc-bg);border:1px solid var(--pc-border);border-radius:14px;box-shadow:var(--pc-shadow);display:none;flex-direction:column;overflow:hidden;z-index:2147483641}
/* 页面内预览打开时：面板临时提到预览覆盖层（2147483646）之上，让「关闭预览」按钮预览中仍可操作（平时不变，不影响弹窗/确认层级） */
#webassist-panel.pc-above-preview{z-index:2147483647;box-shadow:0 0 0 1px var(--pc-border),var(--pc-shadow)}
/* 页面内预览条（面板头部下方，预览打开时显示；平时 hidden 零占用） */
.wa-prev-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 12px;background:var(--pc-accent-soft);border-bottom:1px solid var(--pc-border);font-size:12px;color:var(--pc-muted)}
.wa-prev-bar[hidden]{display:none}
.wa-prev-bar-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
.wa-prev-bar-close{display:inline-flex;align-items:center;gap:4px;border:none;background:transparent;color:var(--pc-accent);cursor:pointer;font-size:12px;padding:2px 6px;border-radius:6px;flex:none}
.wa-prev-bar-close:hover{background:rgba(79,70,229,.12)}
#webassist-panel.pc-open{display:flex;animation:wa-panel-in .3s var(--wa-ease-out)}
#webassist-panel.pc-closing{animation:wa-panel-out .18s var(--wa-ease-in) forwards;pointer-events:none}
.pc-header{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid var(--pc-border);cursor:grab;user-select:none;touch-action:none;}
.pc-header:active{cursor:grabbing}
.pc-logo{width:16px;height:16px;border-radius:5px;flex:none;display:flex;align-items:center;justify-content:center;margin-right:6px}
.pc-title{font-weight:600;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:200px;flex:1;min-width:0}
.pc-header-btns{display:flex;gap:2px}
.pc-icon-btn{background:none;border:none;cursor:pointer;font-size:15px;color:var(--pc-muted);padding:4px 6px;border-radius:6px}
.pc-icon-btn:hover{background:var(--pc-accent-soft);color:var(--pc-fg)}
.pc-icon-btn:disabled{opacity:.4;cursor:not-allowed}
.pc-header-btns .pc-icon-btn svg{width:15px;height:15px;display:block}
.pc-messages-wrap{position:relative;flex:1;min-height:0;display:flex;flex-direction:column}
.pc-messages{flex:1;overflow-y:auto;position:relative}
.pc-msgs-content{padding:12px;display:flex;flex-direction:column;gap:10px;min-height:100%}
.pc-msgs-content>.pc-msgs-session{display:none;flex:1;flex-direction:column;gap:10px;min-height:100%}
.pc-msgs-content>.pc-msgs-session.pc-active{display:flex}
.pc-msgs-content>*{animation:wa-fade-up-in .24s var(--wa-ease-out)}
.pc-msg{max-width:100%;position:relative;content-visibility:auto;contain-intrinsic-size:auto 120px}
.pc-user{display:flex;justify-content:flex-end;flex-direction:column;align-items:flex-end}
.pc-ai{display:flex;flex-direction:column;align-items:stretch}
.pc-user .pc-bubble{background:var(--pc-accent);color:var(--pc-on-accent);padding:8px 12px;border-radius:12px 12px 2px 12px;max-width:85%;white-space:pre-wrap;word-break:break-word}
.pc-ai .pc-bubble{background:var(--pc-ai-bg);border:1px solid var(--pc-border);border-radius:12px 12px 12px 2px;padding:10px 12px}
.pc-actions{display:flex;gap:2px;margin-top:4px;opacity:0;transition:opacity .15s}
.pc-msg:hover .pc-actions{opacity:1}
.pc-user .pc-actions{justify-content:flex-end}
.pc-act-btn{background:none;border:none;cursor:pointer;padding:4px;border-radius:6px;color:var(--pc-muted);display:flex;align-items:center;justify-content:center}
.pc-act-btn:hover{background:var(--pc-accent-soft);color:var(--pc-fg)}
.pc-act-btn svg{width:13px;height:13px}
.pc-act-btn.pc-copied{color:#22c55e;animation:wa-pop-in .3s var(--wa-ease-out)}
.pc-edit-input{width:100%;resize:vertical;border:1px solid var(--pc-accent);border-radius:8px;padding:6px 8px;background:var(--pc-bg);color:var(--pc-fg);font-size:13px;font-family:inherit;outline:none;min-height:60px}
/* 用户消息编辑态：气泡转中性「编辑卡片」（白底 + accent 边框 + 柔和光晕），
   textarea 铺满去边框融入卡片，避免白色方块叠在彩色气泡上的撞色；操作按钮常显（编辑中不依赖 hover） */
.pc-user.pc-editing .pc-bubble{background:var(--pc-bg);border:1px solid var(--pc-accent);color:var(--pc-fg);border-radius:12px 12px 2px 12px;box-shadow:0 0 0 3px var(--pc-accent-soft)}
.pc-user.pc-editing{content-visibility:visible}
.pc-user.pc-editing .pc-actions{opacity:1}
.pc-user.pc-editing .pc-edit-input{background:transparent;border:none;border-radius:0;padding:0;color:var(--pc-fg)}
.pc-thinking{background:var(--pc-accent-soft);border-radius:8px;margin-bottom:8px}
.pc-thinking summary{cursor:pointer;padding:4px 8px;color:var(--pc-muted);font-size:12px;user-select:none;list-style:none}
.pc-thinking summary::before{content:"▸ ";font-size:10px}
.pc-thinking[open] summary::before{content:"▾ "}
.pc-thinking-body{padding:0 8px 8px;color:var(--pc-muted);font-size:12px;white-space:pre-wrap;max-height:240px;overflow-y:auto;border-top:1px dashed var(--pc-border)}
.pc-content{position:relative}
.pc-content-inner{overflow:hidden;word-break:break-word}
.pc-content-inner p{margin:0 0 8px}
.pc-content-inner p:last-child{margin-bottom:0}
.pc-content-inner h1,.pc-content-inner h2,.pc-content-inner h3,.pc-content-inner h4{margin:10px 0 6px;font-size:1.15em;font-weight:600}
.pc-content-inner ul,.pc-content-inner ol{margin:4px 0 8px;padding-left:20px}
.pc-content-inner li{margin:2px 0}
.pc-content-inner code{background:var(--pc-code-bg);padding:1px 5px;border-radius:4px;font-size:12px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.pc-content-inner pre{background:var(--pc-code-bg);border-radius:8px;padding:8px 10px;overflow-x:auto;margin:8px 0}
.pc-content-inner pre code{background:none;padding:0}
.pc-content-inner blockquote{border-left:3px solid var(--pc-accent);margin:6px 0;padding:2px 10px;color:var(--pc-muted)}
.pc-content-inner a{color:var(--pc-accent)}
.pc-toggle{background:none;border:none;color:var(--pc-accent);cursor:pointer;font-size:12px;padding:2px 0}
.pc-tool{background:var(--pc-code-bg);border-radius:8px;font-size:12px}
.pc-tool summary{cursor:pointer;padding:6px 10px;user-select:none;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.pc-tool pre{margin:0;padding:6px 10px;border-top:1px solid var(--pc-border);white-space:pre-wrap;word-break:break-all;max-height:200px;overflow-y:auto}
.pc-tool .pc-args{color:var(--pc-muted)}
/* 执行轨迹（思考 + 工具 timeline：过程降级为紧凑列表，每步一行，点击展开详情） */
.pc-trace{border:1px solid var(--pc-border);border-radius:8px;background:var(--pc-ai-bg);margin-bottom:10px;overflow:hidden}
.pc-trace-head{display:flex;align-items:center;gap:8px;padding:6px 10px;cursor:pointer;user-select:none}
.pc-trace-head:hover{background:var(--pc-accent-soft)}
.pc-trace-status{font-size:12px;color:var(--pc-muted);flex:none;white-space:nowrap}
.pc-trace-meta{font-size:11px;color:var(--pc-muted);flex:1;text-align:right;white-space:nowrap}
.pc-trace-toggle{background:none;border:none;color:var(--pc-muted);cursor:pointer;font-size:12px;padding:0 2px;flex:none}
.pc-trace-body{display:flex;flex-direction:column;gap:1px;padding:4px 6px 6px;border-top:1px dashed var(--pc-border)}
.pc-trace.pc-collapsed .pc-trace-body{display:none}
.pc-trace-step{display:flex;align-items:flex-start;gap:6px;padding:4px 6px;border-radius:6px;font-size:12px;cursor:pointer;line-height:1.5}
.pc-trace-step:hover{background:var(--pc-accent-soft)}
.pc-trace-icon{flex:none;font-size:11px;width:18px;text-align:center;line-height:1.6}
.pc-trace-name{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:var(--pc-muted);flex:none;line-height:1.6}
.pc-trace-sum{flex:1;min-width:0;color:var(--pc-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pc-trace-time{flex:none;font-size:11px;color:var(--pc-muted);white-space:nowrap}
.pc-trace-detail{display:none;width:100%;padding:4px 0 2px}
.pc-trace-step.pc-open .pc-trace-detail{display:block}
.pc-trace-label{font-size:10px;color:var(--pc-muted);margin:2px 0 1px}
.pc-trace-code{margin:0;padding:4px 6px;background:var(--pc-code-bg);border-radius:4px;white-space:pre-wrap;word-break:break-all;max-height:160px;overflow-y:auto;font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
/* 「回到底部」小按钮：fixed 定位（坐标由 JS 同步到消息区右下角），accent 实底醒目 + hover 加深放大 */
.pc-scroll-bottom{position:absolute;right:14px;bottom:14px;width:28px;height:28px;border-radius:50%;background:var(--pc-accent);color:var(--pc-on-accent);border:none;box-shadow:0 2px 10px rgba(0,0,0,.28);cursor:pointer;display:none;align-items:center;justify-content:center;z-index:10;transition:background-color .15s ease,transform .15s ease,filter .15s ease,opacity .15s ease}
.pc-scroll-bottom svg{width:14px;height:14px}
.pc-scroll-bottom:hover{filter:brightness(.88);transform:scale(1.08)}
.pc-scroll-bottom.pc-show{display:flex}
@keyframes pc-spin{to{transform:rotate(360deg)}}
.pc-system{text-align:center;color:var(--pc-muted);font-size:12px;padding:4px}
.pc-footer{display:flex;align-items:flex-end;gap:8px;padding:10px 12px;border-top:1px solid var(--pc-border)}
/* 用量总览条（footer 上方，设置「显示用量总览」开启后展示；monospace 数值，弱化主色调） */
.pc-stats-bar{display:none;align-items:center;gap:14px;padding:5px 14px;font-size:10.5px;line-height:1;color:var(--pc-muted);background:var(--pc-ai-bg);border-top:1px solid var(--pc-border);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:nowrap;overflow-x:auto;scrollbar-width:none}
.pc-stats-bar.show{display:flex}
.pc-stats-bar::-webkit-scrollbar{display:none}
.pc-stats-bar .pc-stat{display:inline-flex;align-items:center;gap:4px;flex:none}
.pc-stats-bar .pc-stat b{color:var(--pc-fg);font-weight:600}
.pc-input{flex:1;resize:none;border:1px solid var(--pc-border);border-radius:10px;padding:8px 10px;background:var(--pc-bg);color:var(--pc-fg);font-size:13px;line-height:1.5;max-height:120px;outline:none;font-family:inherit}
.pc-input:focus{border-color:var(--pc-accent)}
.pc-send{background:var(--pc-accent);color:var(--pc-on-accent);border:none;border-radius:10px;padding:8px 16px;cursor:pointer;font-size:13px;white-space:nowrap}
.pc-send.pc-stop{background:var(--pc-muted)}
.pc-send.pc-stop::before{content:"";display:inline-block;width:12px;height:12px;border:2px solid rgba(255,255,255,.35);border-top-color:#fff;border-radius:50%;animation:pc-spin .8s linear infinite;margin-right:6px;vertical-align:-2px}
.pc-overlay{position:fixed;inset:0;background:rgba(0,0,0,.4);display:none;align-items:center;justify-content:center;z-index:2147483646}
/* 确认弹窗＝多级弹框最终确认层：高于一切弹窗与会话下拉（删除会话确认、设置关闭确认、工具配置丢弃确认等被上级弹窗遮挡的场景）。
   注意：z-index 浏览器上限为 2147483647（2^31-1），写 2147483648 会被钳制回 2147483647——与下拉同层时
   取决于 DOM 顺序（下拉在 confirm 之后，会盖住确认框）。故下拉固定 2147483646（见 #wa-conv-dropdown），
   确认层保持 2147483647 恒为最高。 */
#pc-confirm{z-index:2147483647}
.pc-overlay.pc-open{display:flex;animation:wa-ov-in .2s ease}
.pc-overlay.pc-closing{animation:wa-ov-out .16s var(--wa-ease-in) forwards;pointer-events:none}
.pc-overlay.pc-open .pc-settings-card,.pc-overlay.pc-open .pc-confirm-card{animation:wa-card-in .26s var(--wa-ease-out)}
.pc-settings-card{background:var(--pc-bg);border-radius:14px;width:420px;max-width:calc(100vw - 48px);max-height:85vh;overflow:hidden;box-shadow:var(--pc-shadow);display:flex;flex-direction:column;gap:0}
.pc-settings-title{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:16px;font-weight:600;padding:14px 20px 12px;border-bottom:1px solid var(--pc-border)}
.pc-settings-body{flex:1;overflow-y:auto;padding:12px 20px 20px;display:flex;flex-direction:column;gap:6px}
.pc-settings-close{background:none;border:none;color:var(--pc-muted);cursor:pointer;padding:2px 5px;border-radius:6px;display:flex;line-height:1;flex:none}
.pc-settings-close svg{width:14px;height:14px}
.pc-settings-close:hover{background:var(--pc-accent-soft);color:var(--pc-fg)}
.pc-label{font-size:12px;color:var(--pc-muted);margin-top:6px}
.pc-label svg{width:12px;height:12px;vertical-align:-2px;margin-right:3px}
.pc-input-f{border:1px solid var(--pc-border);border-radius:8px;padding:8px 10px;background:var(--pc-bg);color:var(--pc-fg);font-size:13px;outline:none;font-family:inherit}
.pc-input-f:focus{border-color:var(--pc-accent)}
#pc-settings select.pc-input-f{width:100%;padding:7px 10px}
#webassist-root .pc-textarea{min-height:120px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.5}
.pc-check-row{display:flex;align-items:center;gap:8px;margin-top:10px}
.pc-shortcut-row{display:flex;gap:6px;align-items:center;margin-top:6px}
.pc-shortcut-row span{font-size:12px;color:var(--pc-muted);flex:none}
.pc-shortcut-row .pc-input-f{flex:1;min-width:0}
.pc-check-row input{width:16px;height:16px;accent-color:var(--pc-accent)}
.pc-settings-row{display:flex;gap:8px;margin-top:14px}
.pc-btn{flex:1;border:1px solid var(--pc-border);background:var(--pc-bg);color:var(--pc-fg);border-radius:8px;padding:8px;cursor:pointer;font-size:13px}
.pc-btn-primary{background:var(--pc-accent);border-color:var(--pc-accent);color:var(--pc-on-accent)}
.pc-btn:disabled{opacity:.45;cursor:not-allowed}
.pc-btn-danger{color:#ef4444;border-color:#fecaca}
.pc-btn-danger:hover:not(:disabled){background:#fef2f2;border-color:#ef4444}
/* Google Drive 备份区：授权码行（输入+提交）+ 操作按钮两行分组；紧凑小按钮，禁用态统一变灰 */
.pc-drive-code-row{display:flex;gap:6px;margin-top:6px}
.pc-drive-code-row .pc-input-f{flex:1;min-width:0;padding:6px 8px;font-size:12px}
.pc-drive-code-row .pc-btn{flex:none;padding:6px 12px;font-size:12px}
.pc-drive-actions{display:flex;gap:6px;margin-top:6px}
.pc-drive-actions .pc-btn{flex:1;padding:5px 4px;font-size:12px;white-space:nowrap}
.pc-settings-status{font-size:12px;margin-top:8px;min-height:16px;line-height:1.5;word-break:break-all;flex-shrink:0}
.pc-settings-status.pc-ok{color:#22c55e}
.pc-settings-status.pc-err{color:#ef4444}
.pc-hint{font-size:11px;color:var(--pc-muted);line-height:1.5;margin-top:2px;white-space:pre-wrap}
/* 设置面板分组折叠（details/summary）：组标题带 chevron，open 时内容 flex 排列；组内元素间距统一由 gap 控制。
   details 不能直接设 display:flex（Chrome 会放弃原生折叠隐藏，收起后子元素仍显示）——flex 仅在 [open] 时应用，
   收起时用显式规则隐藏非 summary 子元素。 */
.pc-settings-group{border:1px solid var(--pc-border);border-radius:10px;padding:0 12px;margin-top:2px}
.pc-settings-group[open]{display:flex;flex-direction:column;gap:6px}
.pc-settings-group:not([open]) > :not(summary){display:none !important}
.pc-settings-group > summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:6px;padding:9px 0;font-size:13px;font-weight:600;color:var(--pc-fg);user-select:none}
.pc-settings-group > summary::-webkit-details-marker{display:none}
.pc-settings-group > summary::before{content:"";width:7px;height:7px;border-right:2px solid var(--pc-muted);border-bottom:2px solid var(--pc-muted);transform:rotate(-45deg);transition:transform .15s;margin-left:2px;flex:none}
.pc-settings-group[open] > summary::before{transform:rotate(45deg)}
.pc-settings-group > summary:hover{color:var(--pc-accent)}
.pc-settings-group > *{margin-top:0}
/* 设置页：参考 Web Assist 配置台。所有覆盖均限制在 #pc-settings，避免波及工具、注释与确认弹窗。 */
#pc-settings{--pcs-bg:#f7f8fc;--pcs-surface:#fdfdff;--pcs-surface-soft:#f4f5fb;--pcs-text:#202439;--pcs-muted:#777c91;--pcs-line:#e2e4ee;--pcs-accent:#5747ee;--pcs-accent-soft:#eeecff;--pcs-success:#31a866;--pcs-success-soft:#eaf8ef;--pcs-warn:#a66b13;--pcs-warn-soft:#fff8e9;background:rgba(30,32,48,.28);padding:16px;box-sizing:border-box}
#pc-settings .pc-settings-card{width:400px;max-width:calc(100vw - 48px);max-height:calc(100vh - 32px);border:1px solid rgba(222,224,235,.95);border-radius:18px;background:var(--pcs-bg);color:var(--pcs-text);box-shadow:0 24px 70px rgba(35,37,58,.18)}
#pc-settings .pc-settings-brand{display:flex;align-items:center;gap:10px;min-height:64px;padding:0 16px;background:var(--pcs-surface);border-bottom:1px solid var(--pcs-line);flex:none}
#pc-settings .pc-brand-mark{width:30px;height:30px;color:var(--pcs-accent);display:grid;place-items:center;flex:none}
#pc-settings .pc-brand-mark svg{width:28px;height:28px}
#pc-settings .pc-brand-name{font-size:21px;line-height:1.2;font-weight:760;letter-spacing:-.03em;color:var(--pcs-text)}
#pc-settings .pc-brand-context{font-size:13px;color:var(--pcs-muted);padding-left:4px}
#pc-settings .pc-version-badge{font-size:11px;line-height:22px;height:22px;padding:0 9px;border:1px solid var(--pcs-line);border-radius:999px;color:var(--pcs-muted);background:var(--pcs-surface-soft);font-variant-numeric:tabular-nums}
#pc-settings .pc-settings-close{margin-left:auto;width:38px;height:38px;display:grid;place-items:center;padding:0;border-radius:10px;color:var(--pcs-muted)}
#pc-settings .pc-settings-close svg{width:17px;height:17px}
#pc-settings .pc-settings-close:hover{background:var(--pcs-accent-soft);color:var(--pcs-accent)}
#pc-settings .pc-settings-body{padding:10px 10px 14px;gap:10px;background:var(--pcs-bg);scrollbar-gutter:stable}
#pc-settings .pc-config-status,#pc-settings .pc-settings-section,#pc-settings .pc-autosave-bar{border:1px solid var(--pcs-line);border-radius:12px;background:var(--pcs-surface);flex:none}
#pc-settings .pc-config-status{display:grid;grid-template-columns:1fr;align-items:stretch;overflow:hidden}
#pc-settings .pc-config-title{display:flex;align-items:center;min-height:42px;padding:0 14px;font-size:13px;font-weight:700;border-bottom:1px solid var(--pcs-line)}
#pc-settings .pc-status-item{display:flex;align-items:center;gap:10px;min-height:48px;padding:6px 12px;border-bottom:1px solid var(--pcs-line);min-width:0}
#pc-settings .pc-status-item:last-child{border-bottom:0}
#pc-settings .pc-status-icon{width:34px;height:34px;border-radius:10px;background:var(--pcs-surface-soft);color:var(--pcs-muted);display:grid;place-items:center;flex:none}
#pc-settings .pc-status-icon svg{width:17px;height:17px}
#pc-settings .pc-status-item.pc-good .pc-status-icon{background:var(--pcs-success-soft);color:var(--pcs-success)}
#pc-settings .pc-status-copy{display:flex;flex-direction:column;min-width:0;line-height:1.35}
#pc-settings .pc-status-label{font-size:12px;font-weight:650;color:var(--pcs-text);white-space:nowrap}
#pc-settings .pc-status-value{font-size:11px;color:var(--pcs-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#pc-settings .pc-status-item.pc-good .pc-status-value{color:var(--pcs-success)}
#pc-settings .pc-settings-section{padding:0 12px 14px;overflow:hidden}
#pc-settings .pc-section-head{min-height:52px;display:flex;align-items:center;gap:10px;color:var(--pcs-text)}
#pc-settings .pc-section-head svg{width:18px;height:18px;color:var(--pcs-accent);flex:none}
#pc-settings .pc-section-head h2{font:inherit;font-size:14px;font-weight:730;margin:0;letter-spacing:-.01em}
#pc-settings .pc-section-state{margin-left:auto;font-size:11px;font-weight:650;padding:3px 9px;border-radius:999px;background:var(--pcs-success-soft);color:var(--pcs-success);border:1px solid #ccebd7}
#pc-settings .pc-section-state:not(.pc-good){background:var(--pcs-surface-soft);color:var(--pcs-muted);border-color:var(--pcs-line)}
#pc-settings .pc-form-stack{display:flex;flex-direction:column;gap:9px}
#pc-settings .pc-form-row{display:grid;grid-template-columns:1fr;align-items:start;gap:3px}
#pc-settings .pc-field-label{font-size:12px;color:#4c5167;line-height:1.4;white-space:nowrap}
#pc-settings .pc-field-control{display:flex;flex-direction:column;gap:4px;min-width:0}
#pc-settings .pc-input-f{box-sizing:border-box;width:100%;min-height:36px;padding:7px 10px;border:1px solid var(--pcs-line);border-radius:7px;background:var(--pcs-surface);color:var(--pcs-text);font-size:12px;line-height:1.5;box-shadow:0 1px 2px rgba(35,37,58,.025)}
#pc-settings .pc-input-f::placeholder{color:#9a9eb0}
#pc-settings .pc-input-f:hover{border-color:#c8cada}
#pc-settings .pc-input-f:focus{border-color:var(--pcs-accent);box-shadow:0 0 0 3px var(--pcs-accent-soft)}
#pc-settings .pc-field-hint{font-size:10.5px;line-height:1.45;color:var(--pcs-muted)}
#pc-settings .pc-inline-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10px;color:#62677b;background:var(--pcs-surface-soft);padding:2px 5px;border-radius:4px}
#pc-settings .pc-btn{min-height:36px;border-color:var(--pcs-line);border-radius:7px;background:var(--pcs-surface);color:var(--pcs-text);font-size:12px;font-weight:600}
#pc-settings .pc-btn:hover:not(:disabled){border-color:var(--pcs-accent);color:var(--pcs-accent);background:var(--pcs-accent-soft)}
#pc-settings .pc-btn-primary{background:var(--pcs-accent);border-color:var(--pcs-accent);color:#fff}
#pc-settings .pc-btn-primary:hover:not(:disabled){background:#4939dd;color:#fff}
#pc-settings .pc-btn-danger{color:#dc4b55;border-color:#ffb9bd;background:#fffafa}
#pc-settings .pc-test-button{width:100%;margin-top:3px;border-color:var(--pcs-accent);color:var(--pcs-accent);background:transparent}
#pc-settings .pc-settings-status{min-height:0;margin:6px 0 0;font-size:11px}
#pc-settings .pc-capability-list{border-top:1px solid var(--pcs-line)}
#pc-settings .pc-capability-row{display:flex;align-items:center;gap:12px;min-height:58px;padding:7px 8px;border-bottom:1px solid var(--pcs-line)}
#pc-settings .pc-capability-row:last-child{border-bottom:0}
#pc-settings .pc-capability-row.pc-risk{margin-top:6px;border:1px solid #f0d9ad;border-radius:8px;background:var(--pcs-warn-soft)}
#pc-settings .pc-capability-copy{display:flex;flex-direction:column;gap:1px;min-width:0}
#pc-settings .pc-capability-title{font-size:12px;font-weight:650;color:var(--pcs-text)}
#pc-settings .pc-capability-desc{font-size:10.5px;color:var(--pcs-muted)}
#pc-settings .pc-switch{margin-left:auto;flex:none;position:relative;width:42px;height:24px}
#pc-settings .pc-switch input{position:absolute;inset:0;width:42px;height:24px;margin:0;opacity:0;cursor:pointer}
#pc-settings .pc-switch-track{display:block;width:42px;height:24px;border-radius:999px;background:#cfd2de;transition:background-color .18s ease;pointer-events:none}
#pc-settings .pc-switch-track::after{content:"";position:absolute;left:3px;top:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(31,34,52,.25);transition:transform .18s var(--wa-ease-out)}
#pc-settings .pc-switch input:checked + .pc-switch-track{background:var(--pcs-accent)}
#pc-settings .pc-switch input:checked + .pc-switch-track::after{transform:translateX(18px)}
#pc-settings .pc-switch input:focus-visible + .pc-switch-track{outline:2px solid var(--pcs-accent);outline-offset:2px}
#pc-settings .pc-shortcuts-layout{display:grid;grid-template-columns:1fr;gap:12px}
#pc-settings .pc-subtitle{font-size:11px;color:var(--pcs-muted);margin-bottom:7px}
#pc-settings .pc-shortcut-main{display:flex;align-items:stretch}
#pc-settings .pc-shortcut-main .pc-input-f{border-radius:7px 0 0 7px}
#pc-settings .pc-shortcut-suffix{display:flex;align-items:center;padding:0 10px;border:1px solid var(--pcs-line);border-left:0;border-radius:0 7px 7px 0;background:var(--pcs-accent-soft);color:var(--pcs-accent);font-size:11px;white-space:nowrap}
#pc-settings .pc-quick-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
#pc-settings .pc-quick-field{display:flex;align-items:center;gap:7px}
#pc-settings .pc-quick-field span{font-size:11px;color:var(--pcs-muted);white-space:nowrap}
#pc-settings .pc-quick-field .pc-input-f{text-align:center}
#pc-settings .pc-check-row{margin-top:12px;align-items:flex-start}
#pc-settings .pc-check-row > input{width:16px;height:16px;margin-top:2px;accent-color:var(--pcs-accent);flex:none}
#pc-settings .pc-check-row label{font-size:11.5px;color:#4d5268;line-height:1.5}
#pc-settings .pc-check-row label small{display:block;color:var(--pcs-muted);font-size:10.5px}
#pc-settings .pc-select-grid{display:grid;grid-template-columns:1fr;gap:10px;margin-top:12px}
#pc-settings .pc-select-field{display:flex;flex-direction:column;gap:5px;min-width:0}
#pc-settings .pc-select-field label{font-size:11px;color:var(--pcs-muted)}
#pc-settings .pc-settings-tabs{display:grid;grid-template-columns:repeat(3,1fr);border-bottom:1px solid var(--pcs-line);margin-bottom:14px}
#pc-settings .pc-settings-tab{min-height:38px;border:0;background:none;color:var(--pcs-muted);font-size:12px;cursor:pointer;position:relative}
#pc-settings .pc-settings-tab::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;background:transparent}
#pc-settings .pc-settings-tab[aria-selected="true"]{color:var(--pcs-accent);font-weight:650}
#pc-settings .pc-settings-tab[aria-selected="true"]::after{background:var(--pcs-accent)}
#pc-settings .pc-extension-grid{display:grid;grid-template-columns:1fr;gap:12px}
#pc-settings .pc-extension-block{scroll-margin-top:12px}
#pc-settings .pc-extension-block + .pc-extension-block{margin-top:14px}
#pc-settings .pc-extension-block-title{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;font-size:11px;color:#4d5268}
#pc-settings .pc-extension-block-title strong{font-size:12px;color:var(--pcs-text)}
#pc-settings .pc-extension-field{display:flex;flex-direction:column;gap:6px;min-width:0;font-size:11px;color:#4d5268}
#pc-settings .pc-extension-count{font-size:10px;background:var(--pcs-surface-soft);color:var(--pcs-muted);padding:2px 7px;border-radius:999px}
#pc-settings .pc-textarea{min-height:76px;font-size:11px;line-height:1.45;resize:vertical}
#pc-settings .pc-tools-textarea{min-height:142px}
#pc-settings .pc-memory-textarea{min-height:76px}
#pc-settings .pc-extension-help{display:flex;gap:8px;align-items:flex-start;margin-top:14px;padding:10px 12px;border:1px solid #bed3ff;border-radius:8px;background:#f2f6ff;color:#59627a;font-size:10.5px;line-height:1.5}
#pc-settings .pc-extension-help svg{width:15px;height:15px;color:#5d7ff3;flex:none;margin-top:1px}
#pc-settings .pc-service-box{border:1px solid var(--pcs-line);border-radius:9px;padding:10px;background:#fbfbfe}
#pc-settings .pc-service-box + .pc-service-box{margin-top:10px}
#pc-settings .pc-service-title{font-size:12px;font-weight:680;margin-bottom:3px;color:var(--pcs-text)}
#pc-settings .pc-service-meta{font-size:10.5px;color:var(--pcs-muted);margin-bottom:8px}
#pc-settings .pc-server-grid{display:grid;grid-template-columns:1fr;gap:8px;align-items:end}
#pc-settings .pc-service-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
#pc-settings .pc-service-head > div{min-width:0;flex:1}
#pc-settings .pc-service-status-icon{width:10px;height:10px;border-radius:50%;background:var(--pcs-line);flex-shrink:0;margin-top:3px}
#pc-settings .pc-service-status-icon.pc-ok{background:#22c55e;box-shadow:0 0 6px rgba(34,197,94,.5)}
#pc-settings .pc-service-status-icon.pc-err{background:#ef4444;box-shadow:0 0 6px rgba(239,68,68,.45)}
#pc-settings .pc-service-actions,#pc-settings .pc-drive-actions{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:10px}
#pc-settings .pc-service-actions{grid-template-columns:repeat(2,minmax(0,1fr))}
#pc-settings .pc-drive-code-row{margin-top:8px}
#pc-settings .pc-drive-actions .pc-btn{min-height:34px;padding:6px;font-size:11px}
#pc-settings .pc-autosave-bar{display:flex;align-items:center;gap:8px;min-height:42px;padding:0 16px;color:var(--pcs-muted);font-size:11px}
#pc-settings .pc-autosave-dot{width:8px;height:8px;border-radius:50%;background:var(--pcs-success);box-shadow:0 0 0 3px var(--pcs-success-soft)}
#pc-settings button:focus-visible,#pc-settings input:focus-visible,#pc-settings textarea:focus-visible,#pc-settings select:focus-visible{outline:2px solid var(--pcs-accent);outline-offset:2px}
@media (prefers-color-scheme:dark){#pc-settings{--pcs-bg:#191b28;--pcs-surface:#222534;--pcs-surface-soft:#2b2e3e;--pcs-text:#f1f2f7;--pcs-muted:#a6aabd;--pcs-line:#393d4f;--pcs-accent:#9187ff;--pcs-accent-soft:#302c55;--pcs-success:#65d696;--pcs-success-soft:#203c30;--pcs-warn:#efb75d;--pcs-warn-soft:#3b3020}#pc-settings .pc-service-box{background:#1e2130}#pc-settings .pc-field-label,#pc-settings .pc-capability-title,#pc-settings .pc-check-row label,#pc-settings .pc-extension-block-title{color:#d5d7e2}#pc-settings .pc-btn-danger{background:#372328;border-color:#744048;color:#ff9299}#pc-settings .pc-extension-help{background:#232b43;border-color:#42547e;color:#bdc8e5}}
@media (max-width:480px){#pc-settings{padding:0;align-items:stretch}#pc-settings .pc-settings-card{width:100vw;max-width:100vw;max-height:100vh;height:100vh;border:0;border-radius:0}#pc-settings .pc-settings-brand{min-height:60px}#pc-settings .pc-brand-name{font-size:18px}#pc-settings .pc-brand-context{display:none}#pc-settings .pc-settings-body{padding-bottom:max(14px,env(safe-area-inset-bottom,0px))}#pc-settings .pc-quick-grid{grid-template-columns:1fr}#pc-settings .pc-drive-actions{grid-template-columns:1fr}}
/* 截图卡片（对话流中可见，点击放大） */
.wa-shot-box{display:flex;flex-wrap:wrap;gap:8px;padding:2px 2px 8px}
.wa-shot-card{max-width:300px;background:var(--pc-bg);border:1px solid var(--pc-border);border-radius:10px;padding:6px;cursor:zoom-in;transition:box-shadow .15s}
.wa-shot-card:hover{box-shadow:var(--pc-shadow)}
.wa-shot-card img{display:block;width:100%;border-radius:6px;background:#fff}
.wa-shot-meta{font-size:11px;color:var(--pc-muted);padding:4px 2px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* 文件下载卡片（对话中生成，点击下载） */
.wa-file-card{display:flex;align-items:center;gap:8px;width:100%;max-width:400px;min-width:0;box-sizing:border-box;background:var(--pc-bg);border:1px solid var(--pc-border);border-radius:10px;padding:6px 8px;transition:box-shadow .15s}
.wa-file-card:hover{box-shadow:var(--pc-shadow)}
.wa-file-name{flex:1;min-width:0;font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.wa-file-meta{font-size:11px;color:var(--pc-muted);flex:none}
.wa-file-dl{background:var(--pc-accent);color:var(--pc-on-accent);border:none;border-radius:6px;padding:3px 8px;cursor:pointer;font-size:11px;display:flex;align-items:center;gap:4px;flex:none;white-space:nowrap}
.wa-file-dl svg{width:11px;height:11px}
.wa-file-dl:hover{filter:brightness(.92)}
.wa-file-prev{background:none;border:1px solid var(--pc-border);color:var(--pc-accent);border-radius:6px;padding:3px 8px;cursor:pointer;font-size:11px;display:flex;align-items:center;gap:4px;flex:none;white-space:nowrap}
.wa-file-prev:hover{background:var(--pc-accent-soft)}
.wa-file-prev svg{width:11px;height:11px}
/* 文件内容就地预览（卡片下方展开：md 渲染 / 代码与文本等宽展示） */
.wa-file-prev-pane{max-width:300px;width:100%;margin-top:2px;background:var(--pc-code-bg);border:1px solid var(--pc-border);border-radius:8px;padding:8px;overflow:hidden}
.wa-file-prev-body{max-height:260px;overflow-y:auto;font-size:12px;line-height:1.6;word-break:break-word}
.wa-file-prev-body pre{margin:0;white-space:pre-wrap;word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;background:transparent}
.wa-file-prev-more{font-size:11px;color:var(--pc-muted);margin-top:6px}
/* 附件缩略条：header 下方、消息区上方（截图 44×44 缩略 / 文件图标+截断名），单行横向滚动 */
.wa-attach-strip{display:none;align-items:center;gap:6px;padding:4px 12px;border-bottom:1px solid var(--pc-border);overflow-x:auto;overflow-y:hidden;flex:none;min-height:52px;box-sizing:border-box;scrollbar-width:none}
.wa-attach-strip.show{display:flex}
.wa-attach-strip::-webkit-scrollbar{display:none}
.wa-attach-chip{flex:none;display:inline-flex;align-items:center;gap:6px;height:38px;max-width:150px;padding:0 8px;background:var(--pc-ai-bg);border:1px solid var(--pc-border);border-radius:10px;cursor:pointer;color:var(--pc-fg);font-size:12px;transition:border-color .15s ease,background-color .15s ease}
.wa-attach-chip:hover{border-color:var(--pc-accent);background:var(--pc-accent-soft)}
.wa-attach-chip:active{transform:scale(.96)}
.wa-attach-shot{width:44px;height:44px;padding:0;background:var(--pc-code-bg)}
.wa-attach-shot img{width:44px;height:44px;object-fit:cover;display:block}
.wa-attach-file-ico{flex:none;width:16px;height:16px;color:var(--pc-accent);display:flex}
.wa-attach-file-ico svg{width:16px;height:16px}
.wa-attach-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;font-weight:600}
/* 定位高亮：点击缩略条后对应消息短暂脉冲（仅 background/outline，无布局位移；reduced-motion 全局降级） */
@keyframes wa-attach-flash{0%{background:var(--pc-accent-soft);outline:2px solid var(--pc-accent);outline-offset:2px}70%{background:var(--pc-accent-soft);outline:2px solid var(--pc-accent);outline-offset:2px}100%{background:transparent;outline:2px solid transparent}}
.pc-msg.pc-msg-flash{animation:wa-attach-flash 1.6s ease-out}
/* 页面内预览（原页面上下文完整还原 HTML：相对路径媒体/脚本/登录态可用，绕开 iframe 的 origin/baseURI/CSP 限制） */
/* 预览浮层挂 document.body（不在 #webassist-root 内），需自带 --pc-* 变量；否则 var(--pc-muted) 等失效，
   ✕ 图标颜色继承页面 body 文本色 → 深色页面下白底白字不可见（用户看不到关闭按钮） */
.wa-inline-preview,.wa-html-frame-box{--pc-bg:#ffffff;--pc-fg:#1f2937;--pc-muted:#6b7280;--pc-accent:#4f46e5;--pc-accent-soft:rgba(79,70,229,.08);--pc-border:#e5e7eb;--pc-ai-bg:#f9fafb;--pc-code-bg:#f3f4f6}
@media (prefers-color-scheme:dark){.wa-inline-preview,.wa-html-frame-box{--pc-bg:#1f2937;--pc-fg:#f3f4f6;--pc-muted:#9ca3af;--pc-accent:#818cf8;--pc-accent-soft:rgba(129,140,248,.12);--pc-border:#374151;--pc-ai-bg:#111827;--pc-code-bg:#0b1220}}
.wa-inline-preview{position:fixed;inset:0;z-index:2147483646;background:#fff;display:flex;flex-direction:column}
.wa-inline-prev-head{flex:none;display:flex;align-items:center;justify-content:space-between;padding:6px 10px;background:#f8fafc;border-bottom:1px solid var(--pc-border);font-size:13px;color:var(--pc-muted)}
/* 预览 HTML 的 <style> 会克隆进主文档全局生效（含 button{display:none} 类重置），
   用更高优先级保住头栏 ✕ 不被预览内容样式隐藏 */
.wa-inline-prev-head .pc-icon-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0}
.wa-inline-prev-body{flex:1;overflow:auto;background:#fff;color:#1f2937}
/* 截图放大 lightbox（挂在 body，不用 root 变量） */
.wa-shot-lb{position:fixed;inset:0;background:rgba(0,0,0,.74);z-index:2147483647;display:flex;align-items:center;justify-content:center;cursor:zoom-out;animation:wa-ov-in .18s ease}
.wa-shot-lb img{max-width:94vw;max-height:92vh;border-radius:8px;box-shadow:0 8px 40px rgba(0,0,0,.5);background:#fff}
/* HTML 预览浮层（verify_html visual 模式 / 未来在线可视化）：右下角可关闭，浮动 UI 层级 */
.wa-html-frame-box{position:fixed;right:16px;bottom:16px;z-index:2147483645;display:none;flex-direction:column;background:#fff;border:1px solid var(--pc-border);border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.2);overflow:hidden}
.wa-html-frame-head{flex:none;display:flex;align-items:center;justify-content:space-between;padding:6px 8px;background:#f8fafc;border-bottom:1px solid var(--pc-border);font-size:12px;color:var(--pc-muted);cursor:move;user-select:none;touch-action:none;}
.wa-html-frame-head span{font-weight:600}
.wa-html-frame-box .wa-html-frame-head .pc-icon-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box!important;width:26px!important;height:26px!important;padding:0!important;border:none;background:none;color:var(--pc-muted);font-family:inherit!important;font-size:15px!important;line-height:1!important;letter-spacing:0!important;text-transform:none!important;-webkit-appearance:none;appearance:none}
.wa-html-frame-box iframe{flex:1;min-height:0}
/* 预览浮层右下角 resize 手柄（拖动调整宽高，min 320×280 / max 视口内） */
.wa-html-frame-box .wa-html-frame-resize{position:absolute;right:0;bottom:0;box-sizing:border-box!important;width:16px!important;height:16px!important;border:none;background:none;cursor:nwse-resize;padding:0!important;font:inherit!important;letter-spacing:0!important;text-transform:none!important;z-index:1;touch-action:none;-webkit-appearance:none;appearance:none}
.wa-html-frame-resize::after{content:"";position:absolute;right:3px;bottom:3px;width:8px;height:8px;border-right:2px solid var(--pc-muted);border-bottom:2px solid var(--pc-muted);opacity:.65}
.wa-html-frame-resize:hover::after{opacity:1;border-color:var(--pc-accent)}
/* 拖拽遮罩：mousedown 后盖住全视口（透明 fixed），把鼠标事件引回外层文档——
   iframe 内 mouseup 不冒泡到父 document，预览浮层/inline 卡片内的 iframe 会吞掉 mouseup，
   导致「松手仍处于 resize/拖动态」；遮罩确保 mouseup 必然落在外层文档并冒泡到 document */
.wa-drag-mask{position:fixed;inset:0;z-index:2147483647;background:transparent}
@media (prefers-color-scheme:dark){.wa-html-frame-head{background:#1f2937}}
@media (max-width:480px){#webassist-panel{box-sizing:border-box;right:0;bottom:0;width:100vw;max-width:100vw;height:80vh;border-radius:14px 14px 0 0}.pc-footer{padding-bottom:calc(10px + env(safe-area-inset-bottom, 0px))}.pc-panel-resize{display:none}.pc-icon-btn{padding:9px 10px}.pc-icon-btn svg{width:17px;height:17px}.wa-attach-chip{height:42px}.wa-sel-bar button{padding:10px 12px;font-size:13px}}
@media (max-width:480px),(hover:none),(pointer:coarse){#webassist-root .pc-actions{opacity:1}#webassist-root .pc-act-btn,#webassist-root .pc-trace-toggle,#webassist-root .pc-icon-btn{min-width:44px;min-height:44px}#webassist-root .wa-inline-head{min-height:44px}.wa-inline-promote,.wa-inline-close{min-width:44px;min-height:44px;align-items:center;justify-content:center}.wa-inline-send{min-height:44px}#webassist-root .pc-send,#webassist-root .wa-file-dl,#webassist-root .wa-file-prev{min-height:44px}}
#webassist-toasts{--pc-bg:#ffffff;--pc-fg:#1f2937;--pc-muted:#6b7280;--pc-accent:#4f46e5;--pc-accent-soft:rgba(79,70,229,.08);--pc-border:#e5e7eb;--pc-ai-bg:#f9fafb;--pc-code-bg:#f3f4f6;--pc-shadow:0 8px 32px rgba(0,0,0,.16);position:fixed;top:16px;right:16px;z-index:2147483648;display:flex;flex-direction:column;gap:8px;max-width:min(340px,calc(100vw - 32px));pointer-events:none}
@media (prefers-color-scheme:dark){#webassist-toasts{--pc-bg:#1f2937;--pc-fg:#f3f4f6;--pc-muted:#9ca3af;--pc-accent:#818cf8;--pc-accent-soft:rgba(129,140,248,.12);--pc-border:#374151;--pc-ai-bg:#111827;--pc-code-bg:#0b1220;--pc-shadow:0 8px 32px rgba(0,0,0,.5)}}
.pc-toast{pointer-events:auto;background:var(--pc-bg);color:var(--pc-fg);border:1px solid var(--pc-border);border-left:3px solid var(--pc-accent);border-radius:10px;box-shadow:var(--pc-shadow);padding:10px 12px;font-size:13px;line-height:1.5;display:flex;align-items:flex-start;gap:8px;animation:pc-toast-in .2s ease}
.pc-toast.pc-toast-error{border-left-color:#ef4444}
.pc-toast.pc-toast-success{border-left-color:#22c55e}
.pc-toast.pc-toast-warn{border-left-color:#f59e0b}
.pc-toast-msg{flex:1;word-break:break-word}
.pc-toast-close{background:none;border:none;color:var(--pc-muted);cursor:pointer;font-size:14px;line-height:1;padding:2px;flex:none}
.pc-toast.pc-toast-out{opacity:0;transform:translateX(16px);transition:all .25s ease}
@keyframes pc-toast-in{from{opacity:0;transform:translateX(16px)}to{opacity:1;transform:none}}
.pc-confirm-card{background:var(--pc-bg);border-radius:14px;padding:20px;width:320px;max-width:calc(100vw - 48px);box-shadow:var(--pc-shadow);display:flex;flex-direction:column}
.pc-confirm-msg{font-size:14px;line-height:1.6;margin-bottom:16px;word-break:break-word;white-space:pre-wrap}
.pc-confirm-extra{display:none;margin-right:auto}
.pc-confirm-extra.pc-show{display:inline-block}
.pc-selection{display:none;align-items:center;gap:6px;padding:6px 12px;font-size:12px;color:var(--pc-accent);background:var(--pc-accent-soft);border-bottom:1px solid var(--pc-border);animation:wa-fade-in .2s ease}
.pc-selection-text{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pc-selection-clear{background:none;border:none;color:var(--pc-muted);cursor:pointer;font-size:12px;padding:2px;flex:none;display:flex}
.pc-selection-clear svg{width:12px;height:12px}
.pc-selection-clear:hover{color:var(--pc-fg)}
/* 会话列表下拉（多会话并行：运行中可切换/新建；列表项显示「进行中」状态） */
#wa-conv-dropdown{position:fixed;width:320px;max-width:calc(100vw - 48px);max-height:min(60vh,420px);background:var(--pc-bg);border:1px solid var(--pc-border);border-radius:12px;box-shadow:var(--pc-shadow);display:none;flex-direction:column;overflow:hidden;z-index:2147483646}
#wa-conv-dropdown.pc-open{display:flex;animation:wa-drop-in .2s var(--wa-ease-out)}
.wa-conv-head{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid var(--pc-border);font-weight:600}
.wa-conv-list{overflow-y:auto;flex:1;padding:8px;display:flex;flex-direction:column;gap:2px}
.wa-conv-item{display:flex;align-items:center;gap:6px;padding:8px 10px;border-radius:8px;cursor:pointer;border:1px solid transparent}
.wa-conv-item:hover{background:var(--pc-accent-soft)}
.wa-conv-item.pc-active{background:var(--pc-accent-soft);border-color:var(--pc-accent)}
.wa-conv-title{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}
.wa-conv-item .pc-icon-btn{display:flex}
.wa-conv-item .pc-icon-btn svg{width:13px;height:13px}
.wa-conv-dot{width:7px;height:7px;border-radius:50%;background:transparent;flex-shrink:0}
.wa-conv-dot.pc-running{background:var(--pc-accent);animation:pc-spin 1s linear infinite;box-shadow:0 0 6px var(--pc-accent)}
.wa-conv-dot.pc-done{background:#22c55e;box-shadow:0 0 6px rgba(34,197,94,.45);cursor:pointer}
.wa-conv-status{display:none;font-size:11px;color:var(--pc-accent);flex-shrink:0;white-space:nowrap}
.wa-conv-status.pc-show{display:inline}
.wa-conv-status.pc-done{color:#22c55e}
/* 运行中转向消息（steer）标记：发送时非空闲，消息已注入当前任务，非独立新问题 */
.pc-msg .pc-steer-tag{display:inline-block;margin-left:6px;padding:0 5px;border-radius:4px;font-size:10px;line-height:1.6;background:var(--pc-accent-soft);color:var(--pc-accent);vertical-align:2px}
.wa-conv-input{flex:1;border:1px solid var(--pc-accent);border-radius:6px;padding:4px 8px;background:var(--pc-bg);color:var(--pc-fg);font-size:13px;outline:none;font-family:inherit;min-width:0}
.wa-conv-empty{text-align:center;color:var(--pc-muted);padding:24px;font-size:13px}
/* 阅读标注：wa-hl mark（不改变文本内容，仅背景色；position:relative 供注释图标右上角定位） */
.wa-hl{position:relative;background:var(--wa-hl-c,#fef08a);cursor:pointer;border-radius:2px;box-shadow:0 0 0 1px rgba(0,0,0,.05)}
.wa-hl-c-yellow{--wa-hl-c:rgba(252,211,77,.58)}.wa-hl-c-green{--wa-hl-c:rgba(134,239,172,.52)}
.wa-hl-c-blue{--wa-hl-c:rgba(147,197,253,.58)}.wa-hl-c-pink{--wa-hl-c:rgba(249,168,212,.52)}
.wa-hl:hover{filter:saturate(1.4)}
.wa-hl.wa-hl-active{filter:saturate(1.6)}
/* CSS Custom Highlight 引擎（hlEngine=highlight）：真单段连续高亮、零 DOM 污染（只上色不包裹文本） */
::highlight(wa-hl-yellow){background-color:rgba(252,211,77,.58)}
::highlight(wa-hl-green){background-color:rgba(134,239,172,.52)}
::highlight(wa-hl-blue){background-color:rgba(147,197,253,.58)}
::highlight(wa-hl-pink){background-color:rgba(249,168,212,.52)}
/* highlight 引擎交互锚点：选区起点的空行内色块（承载 hover/点击/注释图标，复用 .wa-hl 委托与浮条） */
mark.wa-hl.wa-hl-anchor{display:inline-block;min-width:.9em;height:.9em;border-radius:4px;margin:0 1px;vertical-align:baseline;cursor:pointer;background:var(--wa-hl-c,#fef08a);box-shadow:inset 0 0 0 1px rgba(0,0,0,.16);padding:0;border:none;line-height:1}
mark.wa-hl.wa-hl-anchor.wa-has-note::after{content:"";position:absolute;top:-0.2em;right:-0.05em;width:.5em;height:.5em;background:currentColor;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'/%3E%3C/svg%3E") center/contain no-repeat}
/* 注释气泡（3645 档：高于面板，低于下拉/通知） */
.wa-ann-bubble{position:fixed;z-index:2147483645;max-width:280px;background:var(--pc-bg);border:1px solid var(--pc-border);border-radius:10px;box-shadow:var(--pc-shadow);padding:10px 12px;font-size:13px;line-height:1.6;color:var(--pc-fg)}
.wa-ann-bubble-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px}
.wa-ann-bubble-head > span{display:flex;align-items:center;gap:4px}
.wa-ann-bubble-head svg{width:12px;height:12px}
.wa-ann-bubble-del{background:none;border:none;color:#ef4444;cursor:pointer;font-size:12px;padding:2px;display:flex;align-items:center;gap:3px}
.wa-ann-bubble-del:hover{text-decoration:underline}
.wa-ann-bubble-note{white-space:pre-wrap;word-break:break-word}
.wa-ann-bubble-quote{margin-top:6px;color:var(--pc-muted);font-size:12px;word-break:break-all}
/* 翻译气泡（hover 翻译标记直接显示内容；头部含查看/重译/删除） */
.wa-xlate-bubble{position:fixed;z-index:2147483645;max-width:300px;background:var(--pc-bg);border:1px solid var(--pc-border);border-radius:10px;box-shadow:var(--pc-shadow);padding:10px 12px;font-size:13px;line-height:1.6;color:var(--pc-fg)}
.wa-xlate-bubble-head{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px}
.wa-xlate-bubble-head > span{display:flex;align-items:center;gap:4px;font-weight:600}
.wa-xlate-bubble-head svg{width:12px;height:12px}
.wa-xlate-bubble-head .wa-ann-bubble-edit{flex:none}
.wa-xlate-bubble-quote{margin-top:2px;color:var(--pc-muted);font-size:12px;word-break:break-all}
.wa-xlate-bubble-body{margin-top:6px;max-height:200px;overflow-y:auto}
.wa-xlate-bubble-tr{font-size:13px;word-break:break-word}
.wa-xlate-bubble-df{margin-top:6px;color:var(--pc-muted);font-size:12px;border-top:1px dashed var(--pc-border);padding-top:6px;word-break:break-word}
.wa-xlate-bubble-body p{margin:0 0 6px}
.wa-xlate-bubble-body p:last-child{margin:0}
.wa-xlate-bubble-body ul,.wa-xlate-bubble-body ol{margin:4px 0;padding-left:18px}
.wa-xlate-bubble-body li{margin:2px 0}
/* 选区上下文操作条（选中文本后浮动在选区附近） */
.wa-sel-bar{position:fixed;z-index:2147483645;display:none;flex-direction:row;align-items:center;gap:4px;background:var(--pc-bg);border:1px solid var(--pc-border);border-radius:8px;box-shadow:var(--pc-shadow);padding:3px 4px;font-size:12px}
.wa-sel-bar button{background:none;border:none;color:var(--pc-fg);cursor:pointer;padding:3px 8px;border-radius:6px;font-size:12px;white-space:nowrap;display:flex;align-items:center;gap:4px;justify-content:flex-start}
.wa-sel-bar button svg{width:12px;height:12px}
.wa-sel-bar button:hover{background:var(--pc-accent-soft)}
/* 标注 hover 操作浮条（编辑/加注释/删除） */
.wa-hl-acts{position:fixed;z-index:2147483645;display:none;align-items:center;gap:2px;background:var(--pc-bg);border:1px solid var(--pc-border);border-radius:8px;box-shadow:var(--pc-shadow);padding:3px;font-size:12px}
.wa-hl-acts button{background:none;border:none;color:var(--pc-fg);cursor:pointer;padding:3px 8px;border-radius:6px;font-size:12px;white-space:nowrap;display:flex;align-items:center;gap:4px}
.wa-hl-acts button svg{width:12px;height:12px}
.wa-hl-acts button:hover{background:var(--pc-accent-soft)}
.wa-hl-acts .wa-hl-del{color:#ef4444}
/* 对话锚点标记：起点处行内小图标（内容走 ::after SVG mask，不污染文本匹配；与高亮 mark 不嵌套可重叠） */
.wa-anchor{display:inline-block;cursor:pointer;font-size:10px;line-height:1;vertical-align:baseline;color:var(--pc-accent);background:var(--pc-accent-soft);border:1px solid var(--pc-border);border-radius:4px;padding:0 3px 1px;margin:0 1px;box-shadow:0 1px 2px rgba(0,0,0,.08);position:relative;z-index:1;transition:background-color .12s ease,color .12s ease}
.wa-anchor::after{content:"";width:10px;height:10px;display:inline-block;vertical-align:baseline;background:currentColor;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z'/%3E%3C/svg%3E") center/contain no-repeat}
.wa-anchor:hover{background:var(--pc-accent);color:var(--pc-on-accent);box-shadow:0 1px 4px rgba(0,0,0,.2)}
/* 翻译标记：选区起点行内 🌐（SVG mask globe，与对话锚点同级、不污染文本匹配） */
.wa-xlate{position:relative;cursor:pointer;color:#0ea5e9;text-decoration:underline dotted;text-decoration-color:rgba(14,165,233,.7);text-underline-offset:2px;-webkit-text-decoration:underline dotted;-webkit-text-decoration-color:rgba(14,165,233,.7)}
.wa-xlate:hover{color:#0369a1;text-decoration-color:#0369a1;text-decoration-style:solid}
/* 标记锚点图标（零宽锚点 + absolute icon 浮右上角，不占布局；同段多标记相邻水平排开） */
.wa-xlate-anchor,.wa-note-anchor{display:inline-block;width:0;height:1em;position:relative;vertical-align:baseline;margin-left:3px;color:#0ea5e9;cursor:pointer;z-index:3}
.wa-note-anchor{color:var(--pc-accent,#4f46e5)}
.wa-xlate-anchor::after,.wa-note-anchor::after{content:"";position:fixed;left:var(--icon-left,0);top:var(--icon-top,0);transform:translateX(var(--icon-dx,0));width:12px;height:12px;background:currentColor;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='10'/%3E%3Cpath d='M2 12h20'/%3E%3Cpath d='M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='10'/%3E%3Cpath d='M2 12h20'/%3E%3Cpath d='M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z'/%3E%3C/svg%3E") center/contain no-repeat}
.wa-note-anchor::after{-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'/%3E%3C/svg%3E") center/contain no-repeat}
.wa-xlate-anchor:hover::after,.wa-note-anchor:hover::after{transform:scale(1.15)}
/* 翻译卡片（简洁：原文 + 译文/释义/来源，可拖拽，3645 档） */
.wa-xlate-card{position:fixed;z-index:2147483645;width:340px;max-width:calc(100vw - 32px);max-height:60vh;background:var(--pc-bg);border:1px solid var(--pc-border);border-radius:12px;box-shadow:var(--pc-shadow);display:none;flex-direction:column;overflow:hidden;font-size:13px;line-height:1.6;color:var(--pc-fg)}
.wa-xlate-head{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid var(--pc-border);font-weight:600;cursor:grab;user-select:none;touch-action:none;}
.wa-xlate-head:active{cursor:grabbing}
.wa-xlate-title{display:flex;align-items:center;gap:5px}
.wa-xlate-title svg{width:14px;height:14px;color:var(--pc-accent)}
.wa-xlate-head-actions{display:flex;align-items:center;gap:2px}
.wa-xlate-head-actions button{background:none;border:none;color:var(--pc-muted);cursor:pointer;font-size:13px;padding:2px 5px;border-radius:4px;line-height:1;display:flex;align-items:center}
.wa-xlate-head-actions button svg{width:13px;height:13px;display:block}
.wa-xlate-head-actions button:hover{background:var(--pc-accent-soft);color:var(--pc-fg)}
.wa-xlate-body{padding:10px 12px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;flex:1;min-height:0}
.wa-xlate-src{font-size:12px;color:var(--pc-muted);word-break:break-word;background:var(--pc-accent-soft);border-radius:8px;padding:6px 8px;max-height:80px;overflow-y:auto}
.wa-xlate-sec{display:flex;flex-direction:column;gap:2px}
.wa-xlate-label{font-size:11px;color:var(--pc-muted);font-weight:600}
.wa-xlate-body-html p{margin:0 0 6px}
.wa-xlate-body-html p:last-child{margin:0}
.wa-xlate-body-html ul,.wa-xlate-body-html ol{margin:4px 0;padding-left:18px}
.wa-xlate-body-html li{margin:2px 0}
.wa-xlate-body-html code{background:var(--pc-code-bg);padding:1px 4px;border-radius:4px;font-size:12px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.wa-xlate-body-html a{color:var(--pc-accent)}
.wa-xlate-status{display:flex;align-items:center;justify-content:center;gap:8px;color:var(--pc-muted);font-size:12px;padding:14px 0}
.wa-xlate-spinner{width:14px;height:14px;border-radius:50%;border:2px solid var(--pc-accent-soft);border-top-color:var(--pc-accent);animation:wa-spin .8s linear infinite;flex:none}
@keyframes wa-spin{to{transform:rotate(360deg)}}
/* 气泡编辑按钮 */
.wa-ann-bubble-edit{background:none;border:none;color:var(--pc-accent);cursor:pointer;font-size:12px;padding:2px;display:flex;align-items:center;gap:3px}
.wa-ann-bubble-edit:hover{text-decoration:underline}
/* 注释输入弹窗（色板 + 注释文本） */
.wa-note-card{width:340px}
.wa-note-quote{font-size:12px;color:var(--pc-muted);margin:2px 0 4px;word-break:break-all}
.wa-swatches{display:flex;gap:8px;margin-top:10px}
.wa-swatch{width:22px;height:22px;border-radius:50%;border:2px solid transparent;cursor:pointer;position:relative;box-shadow:inset 0 0 0 1px rgba(0,0,0,.16)}
.wa-swatch:hover{transform:scale(1.15)}
.wa-swatch.pc-active{border-color:var(--pc-accent);box-shadow:inset 0 0 0 1px rgba(0,0,0,.16),0 0 0 3px var(--pc-accent-soft)}
.wa-swatch.pc-active::after{content:"";position:absolute;left:50%;top:50%;width:9px;height:9px;margin:-4.5px 0 0 -4.5px;background:var(--pc-fg);-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='20 6 9 17 4 12'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='20 6 9 17 4 12'/%3E%3C/svg%3E") center/contain no-repeat}
/* Inline Agent：共享消息/轨迹/Composer 的紧凑 Shell */
.wa-inline-chat{position:fixed;z-index:2147483645;width:320px;max-width:calc(100vw - 32px);height:280px;max-height:60vh;background:var(--pc-bg);border:1px solid var(--pc-border);border-radius:12px;box-shadow:var(--pc-shadow);display:none;flex-direction:column;overflow:hidden;font-size:13px;line-height:1.6;color:var(--pc-fg)}
.wa-inline-head{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid var(--pc-border);font-weight:600;cursor:grab;user-select:none;touch-action:none;}
.wa-inline-head:active{cursor:grabbing}
.wa-inline-title{display:flex;align-items:center;gap:5px}
.wa-inline-title svg{width:14px;height:14px}
.wa-inline-head-actions{display:flex;align-items:center;gap:2px}
.wa-inline-head-actions svg{width:14px;height:14px}
.wa-inline-promote{background:none;border:none;color:var(--pc-accent);cursor:pointer;font-size:13px;padding:2px 5px;border-radius:4px;line-height:1;display:flex}
.wa-inline-promote:hover{background:var(--pc-accent-soft)}
.wa-inline-sel{padding:4px 10px;font-size:11px;color:var(--pc-muted);background:var(--pc-accent-soft);border-bottom:1px solid var(--pc-border);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wa-inline-close{background:none;border:none;color:var(--pc-muted);cursor:pointer;font-size:14px;padding:2px 4px;border-radius:4px;display:flex}
.wa-inline-close:hover{background:var(--pc-accent-soft);color:var(--pc-fg)}
.wa-inline-msgs{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px}
/* inline 回到底部按钮（与主面板一致） */
.wa-inline-scroll-btn{position:absolute;right:10px;bottom:52px;width:24px;height:24px;border-radius:50%;background:var(--pc-accent);color:var(--pc-on-accent);border:none;box-shadow:0 2px 8px rgba(0,0,0,.25);cursor:pointer;display:none;align-items:center;justify-content:center;z-index:2}
.wa-inline-scroll-btn svg{width:12px;height:12px}
.wa-inline-scroll-btn.wa-show{display:flex}
.wa-inline-scroll-btn:hover{filter:brightness(.92)}
.wa-inline-message{content-visibility:visible}
.wa-inline-message.pc-user .pc-bubble{padding:6px 10px;border-radius:10px 10px 2px 10px}
.wa-inline-message.pc-ai .pc-bubble{padding:8px 10px;border-radius:10px 10px 10px 2px}
.wa-inline-message .pc-trace{margin-bottom:8px}
.wa-inline-message .pc-trace-head{padding:5px 8px}
.wa-inline-message .pc-content-inner h1,.wa-inline-message .pc-content-inner h2,.wa-inline-message .pc-content-inner h3,.wa-inline-message .pc-content-inner h4{margin:8px 0 4px;font-size:1.1em}
.wa-inline-message .pc-content-inner ul,.wa-inline-message .pc-content-inner ol{margin:4px 0 6px;padding-left:18px}
.wa-inline-message .pc-content-inner pre{border-radius:6px;padding:6px 8px;margin:6px 0}
/* Inline 消息操作复用主 Agent 按钮，仅收紧间距与图标。 */
.wa-inline-actions{display:flex;gap:2px;margin-top:2px;opacity:0;transition:opacity .15s}
.wa-inline-actions .pc-act-btn svg{width:12px;height:12px}
.wa-inline-footer{display:flex;gap:6px;padding:8px;border-top:1px solid var(--pc-border)}
.wa-inline-input{flex:1;resize:none;border:1px solid var(--pc-border);border-radius:8px;padding:6px 8px;background:var(--pc-bg);color:var(--pc-fg);font-size:13px;outline:none;font-family:inherit;max-height:80px;line-height:1.5}
.wa-inline-input:focus{border-color:var(--pc-accent)}
.wa-inline-send{background:var(--pc-accent);color:var(--pc-on-accent);border:none;border-radius:8px;padding:4px 12px;cursor:pointer;font-size:13px;white-space:nowrap}
.wa-inline-send:hover{filter:brightness(.92)}
.wa-inline-send.pc-stop{background:var(--pc-muted)}
.wa-inline-send.pc-stop::before{content:"";display:inline-block;width:12px;height:12px;border:2px solid rgba(255,255,255,.35);border-top-color:#fff;border-radius:50%;animation:pc-spin .8s linear infinite;margin-right:6px;vertical-align:-2px}
/* 右下角 resize 手柄：拖动调整卡片宽高 */
.wa-inline-resize{position:absolute;right:0;bottom:0;width:16px;height:16px;border:none;background:none;cursor:nwse-resize;padding:0;z-index:1;touch-action:none;}
.wa-inline-resize::after{content:"";position:absolute;right:3px;bottom:3px;width:8px;height:8px;border-right:2px solid var(--pc-muted);border-bottom:2px solid var(--pc-muted);opacity:.65}
.wa-inline-resize:hover::after{opacity:1;border-color:var(--pc-accent)}
/* 主面板 resize 手柄（右下角，拖动调宽高，尺寸持久化） */
.pc-panel-resize{position:absolute;right:0;bottom:0;width:16px;height:16px;border:none;background:none;cursor:nwse-resize;padding:0;z-index:3;touch-action:none;}
.pc-panel-resize::after{content:"";position:absolute;right:3px;bottom:3px;width:8px;height:8px;border-right:2px solid var(--pc-muted);border-bottom:2px solid var(--pc-muted);opacity:.65}
.pc-panel-resize:hover::after{opacity:1;border-color:var(--pc-accent)}
/* 翻译卡片 resize 手柄（右下角，拖动调宽高） */
.wa-xlate-resize{position:absolute;right:0;bottom:0;width:16px;height:16px;border:none;background:none;cursor:nwse-resize;padding:0;z-index:1;touch-action:none;}
.wa-xlate-resize::after{content:"";position:absolute;right:3px;bottom:3px;width:8px;height:8px;border-right:2px solid var(--pc-muted);border-bottom:2px solid var(--pc-muted);opacity:.65}
.wa-xlate-resize:hover::after{opacity:1;border-color:var(--pc-accent)}
/* 浮条/卡片入场：display 从隐藏到显示时播放（淡入上滑）；高频浮条用短时值 */
.wa-sel-bar,.wa-hl-acts,.wa-ann-bubble,.wa-xlate-bubble{animation:wa-fade-up-in .16s var(--wa-ease-out)}
.wa-xlate-card,.wa-inline-chat{animation:wa-fade-up-in .2s var(--wa-ease-out)}
/* 按钮反馈：统一点击按压缩放 + hover 平滑过渡（只动 transform/opacity/颜色） */
.pc-send:hover{filter:brightness(1.05)}
.pc-send.pc-stop:hover{filter:none}
.pc-scroll-bottom:active{transform:scale(.9)}
.pc-icon-btn,.pc-btn,.pc-act-btn,.pc-send,.wa-sel-bar button,.wa-hl-acts button,.wa-inline-send,.wa-inline-promote,.wa-inline-close,.wa-xlate-head-actions button,.wa-tools-toggle,.wa-ann-bubble-del,.wa-ann-bubble-edit{transition:transform .12s var(--wa-ease-out),background-color .15s ease,color .15s ease,border-color .15s ease,filter .15s ease}
.pc-icon-btn:active,.pc-btn:active,.pc-act-btn:active,.pc-send:active,.wa-sel-bar button:active,.wa-hl-acts button:active,.wa-inline-send:active,.wa-inline-promote:active,.wa-inline-close:active,.wa-xlate-head-actions button:active,.wa-tools-toggle:active,.wa-ann-bubble-del:active,.wa-ann-bubble-edit:active{transform:scale(.94)}
/* 内容折叠/展开：max-height 平滑过渡（配合 makeCollapsible 先过渡到实际高度再解除限制） */
.pc-content-inner{transition:max-height .25s var(--wa-ease-in-out)}
.pc-toggle:hover{color:var(--pc-accent);text-decoration:underline}
/* 思考/工具块 details 展开：内容从隐藏到显示时淡入上滑 */
.pc-thinking[open] .pc-thinking-body,.pc-tool[open] pre{animation:wa-fade-up-in .2s var(--wa-ease-out)}`;
    style.textContent = PANEL_CSS;
    // CSP 检测：style-src 'none' 等策略会让注入的 <style> 不生效（sheet 为 null），
    // 此时挂载 UI 只会得到无样式的错乱界面 → 返回 false，mountChat 据此跳过挂载（优雅降级）
    return style.sheet !== null;
  }
  const messagesEl = () => document.getElementById("pc-messages");
  // 消息内容容器（flex 布局；滚动容器与回到底部按钮在其外层）。
  // per-session 子树：每个会话一个 .pc-msgs-session 子节点，激活标签 pc-active 显示、其余隐藏——
  // 后台会话流式渲染写自己的子树互不干扰。convId 由 uid() 生成（字母数字），属性选择器无转义风险
  function msgsContentEl(convId = activeConvId) {
    const host = document.getElementById("pc-msgs-content");
    if (!host) return null;
    const cid = convId || "none";
    let el = host.querySelector('.pc-msgs-session[data-conv="' + cid + '"]');
    if (!el) {
      el = document.createElement("div");
      el.className = "pc-msgs-session" + (cid === (activeConvId || "none") ? " pc-active" : "");
      el.dataset.conv = cid;
      host.appendChild(el);
    }
    return el;
  }
  function scrollToBottom(convId = activeConvId) {
    const list = messagesEl();
    if (!list) return;
    if (convId !== activeConvId) return; // 后台会话流式不抢前台滚动
    scrollAgentToBottom(list, getState(convId));
    updateScrollBottomBtn(); // 已回到底部则隐藏按钮
  }
  // 程序化滚底的 scroll 事件可能晚于下一次内容增高到达。记录目标位置后，陈旧事件不会被误判成
  // 用户滚离；若此时底部已经继续下移，就直接追到新的最大 scrollTop。真实用户滚动会偏离目标并暂停。
  function scrollAgentToBottom(scroller, state) {
    if (!scroller || !state || state.scrollPaused) return false;
    scroller.scrollTop = scroller.scrollHeight;
    state.autoScrollTop = scroller.scrollTop;
    return true;
  }
  function settleAgentScroll(state, scroll) {
    if (!state || !scroll || state.scrollPaused) return;
    const seq = ++state.scrollSettleSeq;
    state.scrollSettling = true;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (state.scrollSettleSeq !== seq) return;
        scroll();
        state.scrollSettling = false;
      });
    });
  }
  function updateAgentScrollState(scroller, state) {
    if (!scroller || !state) return true;
    let nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
    const fromAutoScroll = state.scrollSettling
      || (state.autoScrollTop != null && Math.abs(scroller.scrollTop - state.autoScrollTop) < 1);
    if (fromAutoScroll) {
      state.scrollPaused = false;
      if (!nearBottom) {
        scroller.scrollTop = scroller.scrollHeight;
        state.autoScrollTop = scroller.scrollTop;
        nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
      }
    } else {
      state.autoScrollTop = null;
      state.scrollPaused = !nearBottom;
    }
    return nearBottom;
  }
  // 仅滚动消息容器，使目标卡片以 nearest 方式进入可视区；不用 scrollIntoView，避免连带滚动宿主页面。
  function revealWithinMessages(target, scroller, padding = 8) {
    if (!target || !scroller) return;
    const targetRect = target.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    if (targetRect.bottom <= targetRect.top || scrollerRect.bottom <= scrollerRect.top) return;
    const visibleTop = scrollerRect.top + padding;
    const visibleBottom = scrollerRect.bottom - padding;
    const visibleHeight = Math.max(0, visibleBottom - visibleTop);
    const targetHeight = targetRect.bottom - targetRect.top;
    let delta = 0;
    if (targetHeight > visibleHeight) {
      delta = targetRect.top - visibleTop;
    } else if (targetRect.top < visibleTop) {
      delta = targetRect.top - visibleTop;
    } else if (targetRect.bottom > visibleBottom) {
      delta = targetRect.bottom - visibleBottom;
    }
    if (delta) scroller.scrollTop += delta;
  }
  function focusEditorWithinMessages(target, scroller, isStillEditing) {
    if (!target || !scroller) return null;
    target.focus({ preventScroll: true });
    const card = target.closest(".pc-msg") || target;
    revealWithinMessages(card, scroller);
    requestAnimationFrame(() => {
      if (target.isConnected && (!isStillEditing || isStillEditing())) revealWithinMessages(card, scroller);
    });
    return target;
  }
  // 「回到底部」按钮显隐：消息区可滚动且用户未在底部（>40px）时显示。
  // 注意：scrollPaused（用户滚离底部 → 暂停流式跟随）只由 scroll 事件维护（见 mountChat），
  // 这里是被动重算（面板打开/定位/渲染），不更新它——否则面板刚显示（scrollTop 未滚）会被误判为
  // 「用户滚离」，导致打开面板时 rAF 的滚底逻辑被跳过（历史多时停在顶部、按钮误显示在动画中间态）
  function updateScrollBottomBtn() {
    const list = messagesEl();
    const btn = document.getElementById("pc-scroll-bottom");
    if (!list || !btn) return;
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    btn.classList.toggle("pc-show", !nearBottom);
  }
  function makeCollapsible(inner) {
    if (inner.parentElement.querySelector(".pc-toggle")) return; // 幂等：已折叠过，避免重复加按钮
    const lh = parseFloat(getComputedStyle(inner).lineHeight) || 22;
    const maxH = 5 * lh + 2;
    if (inner.scrollHeight <= maxH) return;
    inner.classList.add("pc-collapsed");
    inner.style.maxHeight = maxH + "px";
    const toggle = el("button", "pc-toggle");
    toggle.textContent = "展开 ▾";
    let expandTimer = null;
    toggle.addEventListener("click", () => {
      const collapsed = inner.classList.toggle("pc-collapsed");
      if (collapsed) {
        if (expandTimer) {
          clearTimeout(expandTimer);
          expandTimer = null;
        }
        inner.style.maxHeight = maxH + "px"; // 折叠到 5 行
      } else {
        // 展开：先过渡到内容实际高度，动画完成后解除高度限制（max-height:none 无法过渡）
        inner.style.maxHeight = inner.scrollHeight + "px";
        expandTimer = setTimeout(() => {
          expandTimer = null;
          inner.style.maxHeight = "none";
        }, 260);
      }
      toggle.textContent = collapsed ? "展开 ▾" : "收起";
    });
    inner.parentElement.appendChild(toggle);
  }
  function appendSystem(text, convId = activeConvId) {
    const wrap = el("div", "pc-system");
    wrap.textContent = text;
    const list = msgsContentEl(convId);
    if (list) list.appendChild(wrap);
    scrollToBottom(convId);
  }
  // 右上角通知：默认 3s 自动关闭，可手动关闭，悬停暂停倒计时
  // 后台 tab 状态提示：稳定标题前缀 + 原 favicon 上叠加状态徽标，切回 tab 立即恢复。
  // 运行中以低频 SVG 帧显示蓝色进度环；结束后持久显示成功/失败徽标。
  // 统一由 setFabLoading（运行状态入口）与 visibilitychange 驱动 syncTabStatus。
  let tabStatusMode = null; // "running" | "result"
  let pendingTabOutcome = null; // 并行任务批次结果：error 优先于 success，aborted 不产生完成提示
  let origTitle = document.title;
  let appliedTabTitle = null;
  const TAB_FAVICON_SELECTOR = 'link[rel~="icon"], link[rel="shortcut icon"]';
  const TAB_FAVICON_SVG_MARKER = "webassist-favicon-badge";
  const TAB_FAVICON_FRAME_MS = 1000;
  const TAB_FAVICON_FRAME_COUNT = 8;
  const TAB_FAVICON_ACTIVITY_MIN_MS = 500;
  const FALLBACK_TAB_FAVICON = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAjWklEQVR4nO2dC5SlVXXnz1cgLSACvjJAHJu11GSWr25FRYfEBpeMr9DNJJMMk4w2o0FgUJooPiKPhjFxjbrGxgcokEBixjGDPBrRkThAm5jMLI3SiDrqrFkUGYEgIDSNvLu++e99/3vXPufc+k5V11e61ix/fW7tvf973332d+vUrapbRdGlnzGv3PzAml2P73pVl2YOSKlfl/qE1a9JqTsAaQkUaHhLgmv0/TQRt4D2wKoImtYINBnQPG8UodCaxXvQTOhncc24gT5tw5vZNJNu2r7lGdvTz5AVPwCHb35odTe3a32awzsb7/C5lA5IRvaAAMb+gAnBNVoPuKA9sCqCpjUCTQY0zxtFKLRm8R40GdSKmvu61G9LXbctzTxh6/YtB86mFWTFDsDhZz3w5q7vN+CaNvDCYOgIwVUYD9aA1gMuaA+siqBpjUCTAc3zRhEKrVm8B00GtXZNf1U30121/WPP+DMEo9PhNhrrNvcHPDz3wKl4ZDai9eok6EWIoSMEV2E8WANaD7igPbAqgqY1Ak0GNM8bRSi0ZvEeNBnUWjWeB13Xz/Z9d+nMnnudh2eF+yCNwmgH4BVnyTt+bnNvn8sFzh8vJLoK48Ea0HrABe2BVRE0rRFoMqB53ihCoTWL96DJoNaq8bwxH96H07D52594xnnwl82yD8Dhm3euS7v6S9BqdYr0uIHsQoKrMB6sAa0HXNAeWBVB0xqBJgOa540iFFqzeA+aDGqtGs8bRaj0/faZmf607Z84aFtaBrt9AOTp/pH+gbP7ubQJYU6PG8guJLgK48Ea0HrABe2BVRE0rRFoMqB53ihCoTWL96DJoNaq8bxRhEKco+vSlm9/8p+cBne32K0DIN/K9XP9JZhjDcIczpZdSHAVxoM1oMcGFYWkPbAqgqY1Ak0GNM8bRSi0ZvEeNBnUWjWeN4pQmDZH16ftM6v6Y7dvOWg2LZElH4Aj8JS/a66/El+QHIAwh7NlFxJchfFgDZh2oWWd9sCqCJrWCDQZ0DxvFKHQmsV70GRQa9V43ihCYWgOPBPcN5Nmjtx+/tJeR1jSAcBH/sY5fOTbphnUevxzgqswHqwBQxdqaA+siqBpjUCTAc3zRhEKrVm8B00GtVaN540iFBY7B54Njr/5UwddmhbJog/AL975JEjegyaDWqvG80YRCkudA+/URR8C1Lb5xTufBMl70GRQa9V43ihCYXfnwDt2UYcAdcO8YvNPN/Rzc1eWGyjUfAghuArjwRrQulBBe2BVBE1rBJoMaJ43ilBozeI9aDKotWo8bxShsNw59txjj7WtrwkGDwA+8tfgnX/DL77gw414D5oMaq0azxtFKIwxR0pz9+3Zzazd/qmFvztY8ADI9/kPz+28MfXd6lTS4wZ8CCG4CuPBGtC6UEF7YFUETWsEmgxonjeKUGjN4j1oMqi1ajxvFKEw6hyp3/7dTx+yFs5UFjwAh599/yVprtuYSth3fgMQXIXxYA1oXaigPbAqgqY1Ak0GNM8bRSi0ZvEeNBnUWjWeN4pQGHUOAS6+RTzvO58+eBOiiqkH4BWb79/Q7+quhJuDZkK5QQbjwRrQulBBe2BVBE1rBJoMaJ43ilBozeI9aDKotWo8bxShMOocQnDxE8Ujv/Opg7alguoA6FP/Ljz1p251ivS4gYU2UBgP1oDWhQraA6siaFoj0GRA87xRhEJrFu9Bk0GtVeN5owiFUecQgjsBnwourD8VVAfg8LN2bsadz4Y7T48bGNyA8WANaF2ooD2wKoKmNQJNBjTPG0UotGbxHjQZ1Fo1njeKUBh1DiG4huzRdd1p373w4C0InewA6G/v7HrsRpQegHACmw1uwHiwBsgQFYWkPbAqgqY1Ak0GNM8bRSi0ZvEeNBnUWjWeN4pQGHUOIbiG7dGl/r4n7LvvofH3CbID8Iqzdm5B7alwJ0zuB0NHCK7CeLAG2BAZhaQ9sCqCpjUCTQY0zxtFKLRm8R40GdRaNZ43ilAYdQ4huEa1R5fO+d6Fh2xOxA+AfO5/ZNfOW/yjv8cNDG7AeLAGVEMIhaQ9sCqCpjUCTQY0zxtFKLRm8R40GdRaNZ43ilAYdQ4huMbUPVKa/d5FhxwKq3S4Kdnn/h43MLgB48EaMHWIQtIeWBVB0xqBJgOa540iFFqzeA+aDGqtGs8bRSiMOocQXGNoj67rj//uRb98aQLzB+DM+29BuNqKBjdgPFgDhoYwtAdWRdC0RqDJgOZ5owiF1izegyaDWqvG80YRCqPOIQTXaO0Btn7v4kM2wE4OgLzkO7erx6t+CMDgBowHa8AihkAIAasiaFoj0GRA87xRhEJrFu9Bk0GtVeN5owiFUecQgmu09hCkx6o99zhUXiLWA6Bf/M1NvviTpBNchfFgDVjsELIqgqY1Ak0GNM8bRSi0ZvEeNBnUWjWeN4pQGHUOIbhGaw9Be2ClLp32vy7+5S2TA3DGTnzrl9Zo0giuwniwBixpiJKgaY1AkwHN80YRCq1ZvAdNBrVWjeeNIhRGnUMIrtHaQ9AeWAK+DsCngWdu6OR7//T447do0giuwniwBix1iIygaY1AkwHN80YRCq1ZvAdNBrVWjeeNIhRGnUMIrtHaQ9AeWIa8JvC9P3nmgd3hZz6wse/nLoE2occtwlgbGME1dmcIJ2haI9BkQPO8UYRCaxbvQZNBrVXjeaMIhVHnEIJrtPYQtAdWycxMWtsdfsaOzfje/2zEdRFjbWAE11jOEFHTGoEmA5rnjSIUWrN4D5oMaq0azxtFKIw6hxBco7WHoD2wKqDNpHQ8DsD92+C/KuFNBuMe/5zgGssd4uADZ9KvP+8Jab+9EQvQplHJhbDzobm07TuPptt/MocoEOp0DoEmg1qr5qCndOnIF67CvHj4FmLaYxKQ7M4H59INNz2SbrtnF6KAJIHPIQTXWO7jLiB/TvfyM3fcgp/7r06R+QK8JcE1ljvEGw/bK5392/sgGI/N/+WBdPU3HoEHsIehcwg0GdRaNce8fFU69/eejGA8zvjzHWnr/3gIHsAegs8hBNdY7uMuaD6lr3Yvf//96jmMWDAhuMZyh5CP/K3vG/fBNN74gXvT7ffMwZugcwg0GdRaNfKR/9/OeRqC8XntGXel2+6ePBP4HEJwjeU+7oLmJxQHgF4okKBijCGOO2JV+oNj7Hl/XD5y1U/TZ7/6MDzZjhvSZFBr1Uj+99btnU7/zf0gjM+HLrs/fea6B7ELNjOCa4zxuGve6PvZ+QMweQtDRwiuMcYQwu+/ZlU64TUrewB0DoEmg1qrxvIreQAuuOaB9MlrdsIjky0zxnjcNW/QnRwABu4IwTXGGEKQmhNe80TcVuYAvPE/3Jtu+8nkKRVb1VCTORSaDGieBwc/ZWbFPgWcj3f++TgEyvyWzhiPu+aN4HYv/0McALBQgTHGEILWgJU6APJF4NavT57+uVUONZvDTAY0zxsI1x/+xNG/CBT8AGCPkjEed80bwRX0AAwVCGMMIWiNAHPC0QsfgG/+n8dwexxezdRZwM6H+rTt5kdH/8hXQnjwU2fSUfg28El766voOaGu5KXP2Ssd9ty94NXoAfgCDkDB1GstJJ0Vq4Ka5o3gKoi7l/3hDhgy7zljDCFojUAzdAAu/KuH0qev5bdGgdYs5R4Z1Fo1njeKUNidOU5+45PSSW94EryaaQegtYeg+2BVUNO8EVyF8fwBmLzNGGMIQWsEGmGpB6A1y7Q9HGqtGs8bRSjs7hxLOQCtPQTdB6uCmuaN4CqMpWZyAChExhhC0BqBxljKAWjNstAeCrVWjeeNIhSWM8fJeOefhEMwjXgAWnsIug9WBTXNG8FVGFtN97L34QAUjDGEoDUCTUS/CDy6fQBaswztYVqrxvNGEQrLnUOfAXCbhh2A1h6C7oNVQU3zRnAVxrGmOgBjDCFojUCTAU2fARoHoDVLaw+hVeN5owiFMeY46Y374hBMfx1BDsAnrw6vAxi8r6H7YFVQ07wRXIVxWZMdgNaFCtoAqyJoWiPQZECT/Nvwzh86AJ/68oPwCnBfQ3ooNBnUWjWeN4pQaD0m3oMmg5rUyDPAggfgCzgAuGXwvob0kFVBTfNGcBXG02r8ALQuVNAGWBVB0xqBJgOa5YcOwKevfRC3yacAZ3I3xXqYyaDWqvG8UYRC6zHxHjQZ1KxmSQdgchdHe2BVUNO8EVyF8UI1egAA3IJC0gZYFUHTGoEmA5rnwZIOwPzd4DKgyaDWqvG8UYRC6zHxHjQZ1LwGLPoAzN9F0R5YFdQ0bwRXYTxU0730vfcVEigUbYBVETStEWgyoHmeLPoAhLt5D5oMaq0azxtFKIz9zhf35N9YxAFAXUR7YFVQ07wRXIXxYA2oD0AeIYSAVRE0rRFoMqB53kD4tn+xiAOAOsN70GRQa9V43ihCYSXe+ULzABRfBGoPrApqmjeCqzAerAFyrfkBmPcUbYBVETStEWgyoHneYNg8AF/GASDegyaDWqvG80YRCvKAVATJe9BkUPMaIbhLOQDaA6uCmuaN4CqMB2uAXev8AZi8dbQBVkXQtEagyYDmeSOEiz0A3oMmg1qrxvNGEQr2gGQEyXvQZFDzGiG4wmIPgPbAqqCmeSO4CuPBGhCvdXIA5mNFBayKoGmNQJMBzfNGEf6bX1+V3rl+X3g18hO9q7/+CO7CO9FkUGvVeN4oQiE+IE6QvAdNBjWvEYJr/Nuj9knv+Z394dW8/5J701V/h9c98E9WBTXNG8FVGA/WgPJau5e+BwcgoA2wKoKmNQJNBjTPG0UoHHRgl64540B4OfLLncd9ZMeK/1TPKB8QJUjegyaDmtcIwTVkj0Oeukf6qw/+EqIc+eXQ3zz3rvSje/DTzyn3NW1wD8aDNUDmKMkOgDbAqgia1gg0GdA8bxShYIMc89JVafNx+cuj8tG/Uj/PP3j/u9K6Z38rHfbM78O/O/3KM25FIqUf3PlP0+33Pz39/T/8arrhf69Nt+94OlS5C+4k0GRQ8xohuIZdq7DhlXunP9qYH3r56L/y7/Ci13zZPNQG92A8WAPiHA4kPwDaAKsiaFoj0GRA87xRhEI5iPymzbrnT35OvlI/zz/4yXelt73yqnTM8/8GUZurb/61dMHfrsdBeJo0q6GW7RNco7xW4ZCn7JFevfaJ8FK67saHf24f+VanB0AbYFUETWsEmgxonjeKUBgaRPAeNBnUWjWeJ0c++5vpnNdelPZ7Ij7KlsD9D++Tzv7SW9P1P3wxogDbZ/sE12hdq6A9sCqoad4IrsJ4sAa05ugOe8+9WQ8naF5AkwHN80YRCq1BvAdNBrVWjefJMc/7m3TO6y6Ct/uc9cW3pq03HwEPsH22T3CN1rUK2gOrgprmjeAqjAdrwGLm6A57Nw5ASVB8E5oMaJ43ilBoDeI9aDKotWo8T+Qj/z9tOA/e8jntinek638weSbI9gmu0bpWQXtgVVDTvBFchfFgDVjsHPUBCJEUKDQZ0DxvFKHQGsR70GRQa9V4nsjn/M+96cwlP+0vhHw6+J0/PTfdtuOpiEi+pdK6VkFnxaqgpnkjuArjwRqwlDnyAzDvwWVAkwHN80YRCq1BvAdNBrVWjecNhOe+7sL0G8//GoLxuPrmf57OuOat8AD2KGldq6CzYlVQ07wRXIXxYA1Y6hzzB2DyVtECgSYDmueNIhRag3gPmgxqrRrPGwjlW70vnvBOBOPzuvM/nG67D98ZFLSuVdBZsSqoad4IrsJ4sAbszhyTAxAED2gyoHneKEKhNYj3oMmg1qrxvMHwd19ybXrXUf8Z3vh86CvHpb/4xtHw5mldq6CzYlVQ07wRXIXxYA3Y3Tm6w07HASBaINBkQPO8UYRCaxDvQZNBrVXjeSOEHz12i77YsxLc8MO16dTPvwPehNa1CjorVgU1zRvBVRgP1oDlzOEHQAsEmgxonjeKUGgN4j1oMqi1ajxvFOHn3nymv8I3Nt/HK4a//SfnwMO2jWsVdFasCmqaN4KrMB6sAcudQw+AFgg0GdA8bxSh0BrEe9BkUGvVeN4oQuHG09+EtyvHC//4kua1Cj3+yaqgpnkjuArjwRowxhzdS07/ycSdvM2Bpg0iRSi0BvEeNBnUWjWeN4pQkDm2v/vN8FaOF/zRn+JtQY9bQGfFqqCmeSO4CuPBGiDXWlFI2gOrImiTAxAEB1qVKEKhNYj3oMmg1qrxvFGEgs3xlxvlU8A/wBufH9z5zPRbF08+BTiTbR2dFauCmuaN4CqMB2uAXWtGIWkPrIqgSU33knfhAJRAkWRGEQqtQbwHTQa1Vo3njSIU4hwfPfa8dORzvgVvfK6XLwIvezs8Mr+torNiVVDTvBFchfFgDYjX6hSS9sCqCJrWgPoAILKkU4RCaxDvQZNBrVXjeaMIhXKO3z3s2nT6UZ+FNz4f+sq/Tp/5+tHwQL4tQghYFdQ0bwRXYTxYA8prVQpJe2BVBE1rBJj8AMDzpFGEQmsQ70GTQa1V43mjCIVpc8jLwF868V3wxue1n/gQXg5+GjZGENBZsSqoad4IrsJ4sAZMu9ayTntgVQRNawSa+QOAt540ilBoDeI9aDKotWo8bxShMDTHua+/KB3zgq/BG4+t38ZLwV94i+9h6KxYFdQ0bwRXYTxYA4au1dAeWBVB0xqBRpgcAAj6JlKEQmsQ70GTQa1V43mjCIXWHAfh5eD/evxZab9V4/wwaOfDe6d/hS/+ypeBdVasCmqaN4KrMB6sAa1rFbQHVkXQtEagMbqXvPMn2KJQi1BoDeI9aDKotWo8bxShsNg5jsIXgh/9lx+Dt3xO/fwp6frvvxjePLoPVgU1zRvBVRgP1oDWtQraA6siaFoj0ES6F7/znlzOI6U1yNAGprVqPG8UobDUOdbj08C5b7gY3u5zxhf+Xdp60xHw5tF9sCqoad4IrsJ4sAa0rlXQHlgVQdMagSYDWn4A5j2nNUhrA6FV43mjCIXdneOo535LD8FSPx3I0/4Z17zl/9uPfNEkP38AJm8zWoNIA4Umg1qrRv4Cp/ztXeGGbz+S/YVPY7lzyG8An/RrV+ILw7+F0Ea+4Lvgr9evyOf8g582k169dvIfxFz3rYf8L4QarWsVdB+siqBpjUCTAc3ykwMw8TNag/idaDKotWqm/e3ds/7i/rT1f/LXwsGYcxyCgyAvEr30Wfy18F/6v1Anr/DJt3d/f+uv6K9+ic+7ONoDq4Ka5o3gKow3HLF3+uBbngpvnvddfE+68muTZ6fWtQq6D1ZF0LRGoMmA5nnQvfgPcAAKWoN4A5oMaq0a+chf6A8vvu7su/WZYNQ5hOAarT0E7YFVQU3zRnAVxvKRf92HD4ZX8+p33Z5+dNfj8Ap4X0P3waoImtYINBnQPE+qA9B6QLwBTQa1Vo3kh/706ocv35k+c/3koyID9zWkh0KTQc1rhOAarWsVtAdWBTXNG8FVGEvNm49+UnrfcQciqvnjz96b/uzanfACvK8hPWRVBE1rBJoMaJ43EGYHoPWAeAOaDGqtGsuf9Pp904mvm/7fBl7wpQfSBV/8KbzA5G6K9TCTQc1rhOAarWsVtAdWBTXNG8FVGFvNKRuenE5ZP/2/DfzEVTvSx6/cAY9M7uJoD6yKoGmNQJMBzfMGQz8ArQfEG9BkUGvVeB4s6QDM3w0uA5oMal4jBNdoXaugPbAqqGneCK7CONacsh4HYMMiDsD8XRTtgVURNK0RaDKged4IoR4AALcgSN6AJoNaq8bz5CS880/EIZhGdgDC3bwHTQY1rxGCa7SuVdAeWBXUNG8EV2Fc1ugzQOsAoC6iPbAqgqY1Ak0GNM8bRditPe3uQgJB8QY0GdRaNZ43EOozAG7T8AOAOsN70GRQ8xohuMbP650vNA/AFTgAAe2BVRE0rRFoMqB53ihCoT4AIfIGNBnUWjWeNxg2D8A1OADEe9BkUPMaIbjGz/OdLwweAHz06zMA0R5YFUHTGoEmA5rnjSIU5DHJD8C8B5cBTQa1Vo3njRAOHoAv4gDIMwDwHjQZ1LxGCK4hF1pRSNoDq4Ka5o3gKoyHahZ7ALQHVkXQtEagyYDmeaMIBXtM5g/A5K3iDWgyqLVqPG8U4WIOgPegyaDmNUJwDbvQjELSHlgV1DRvBFdhPFgDFnMAtAdWRdC0RqDJgOZ5owiF+JhMDsB8DJcBTQa1Vo3njSIUTnz9PjgE+R+HMOQAnI+bMuW+pmX7BNeIF+oUkvbAqqCmeSO4CuPBGiBzvP3Y/QcPwMeuvA+FCEqC5vvQZEDzvFGEgswS6dZuwgEg3oAmg1qrxvNGEQoyxElv2Ld9AKbc17Rsn+AaskdFIWkPrApqmjeCqzAerAE2x9AB+Dje+eUXgcrkrorvQ5MBzfNGEQo2S8QPgDegyaDWqvG8UYSCDdE8APK/UCmZ3BWGjhBcw/bIKCTtgVVBTfNGcBXGgzUgzrHkAzB/V7gMaDKged4oQiHO4kDSA+ANaDKotWo8bxShEIdY8gHgXbN9gmvEPZxC0h5YFdQ0bwRXYTxYA8o5lnQAwl19H5oMaJ43ilAoZ1EodWs23TVxJ29zqPkmNBnQPG8UoVAOsaQDwLtm+wTXKPdQCkl7YFVQ07wRXIXxYA2YNsfb8c4/BYdgGtkBCHf1fWgyoHneKEJh2iyxbnIAguBQ8yRNBjTPG0UoTBtCvgtY6H+h8o0fPqq3nNAjuMb9D86l67c/nP+/eIs6nRWrgprmjeAqjOWnevLz/CfvM4OoZsqlKi/71VXp5f9s8sehSvwAhPv6LDQZ0DxvFKEw7XGPddKjW3MqDkAJFSlQaDKged4oQmGhIfQZYIEDsBzef+nkjy7KHhGdFauCmuaN4CqMp/08fwz0AFyOA0B8FpoMaJ43ilBY6HE3rEd9ABhZgZkMaJ43ilAYGmKlDoBw9HvvzJ4JdFasCmqaN4KrMJaP/IV+nr9cPn4FDoA8AwCfhSYDmueNIhSGHnfBe8DkB4BeLKiA5nmjCIXWECt5AP7jX+5If/7fwyuJWBXUNG8EV2EsNUM/z18udgBkH4UmA5rnjSIUWo+796CRrwFmETwLN6XHP4UmA5rnjSIUFjOE/O3cd/9W/utgY2EHQPaRVUFN80ZwFcZWs5IH4L0X3p0u/2t+0TvZLgeazeEUobCYx12hAbfKAdiW5tKrEEDv8RbQZEDzvFGEwmKHkL+Y+eUPPB3e+MingLH/Aqf8rd/rPjL+pwD5W8HHvJ+/Eja/3TzQ4hxKEQqLfdzNTOi/2q15Bw5ASq+aXkCged4oQmGpQ6x/xd7pA2+a/q3R7rKSf3v32CP2SR9867hfBL4HH/1XyEc/98iAls0hFKGw1Md9nskB2IyCsxEhxq0EGvJwAkUo7O4Q8pF11ItWpf32nkGqSJYMpOUj6Wfxt3cPedoe6dUvnvJtYFGX9YhQlnm/8s0Hf04f+RO6vj8HnwJ+vLGfS5dMKxCtx7+MIhSWM4RpXiME12jtIWgPrApqmjeCqzAerAFjzCFojUCTAc3zRhEKrVm8B00GtJkuHS8HYE2/K90IKQcF3sAoQmG5QwheIwTXaO0haA+sCmqaN4KrMB6sAWPMIWiNQJMBzfNGEQqtWbwHTQa1vttjbQeb1rz9x/I34/eHOwGBNzCKUBhlCPxzgmu09hC0B1YFNc0bwVUYD9aAMeYQtEagyYDmeaMIhdYs3oMmgxpqdsx+/jkH8ADceRVeFFwPVzJYeBMpQmGkIfCWBNdo7SFoD6wKapo3gqswHqwBY8whaI1AkwHN80YRCq1ZvAdNBjXWbMUB2MADcNcmiB8VHRZKoAiFEYeYEFyjtYegPbAqqGneCK7CeLAGjDGHoDUCTQY0zxtFKLRm8R40GdS8JqXTcAC2TA7ApntX948/dktITihCYeQhJKho7SFoD6wKapo3gqswHqwBY8whaI1AkwHN80YRCq1ZvAdNBrWs5gl7Hjr7uUNn9QAIL8SnASQmnwYEKSoYdQghuEZrD0F7YFVQ07wRXIXxYA0YYw5BawSaDGieN4pQaM3iPWgyqGU13eTpHx5cgi8EN871/SVwJ0UFow4hBNdo7SFoD6wKapo3gqswHqwBY8whaI1AkwHN80YRCq1ZvAdNBrWqZqY7fvayZ1+aQIeb86JT7pT/gdD+cDNGHUIIrtHaQ9AeWBXUNG8EV2E8WAPGmEPQGoEmA5rnjSIUWrN4D5oMalNqbp29/DmrE8kOwAtPuXMzCs+G64w6hBBco7WHoD2wKqhp3giuwniwBowxh6A1Ak0GNM8bRSi0ZvEeNBnUptZ06Rw8/W9OpMPNwReDB/SPPTqLen0WGHUIIbhGaw9Be2BVUNO8EVyF8WANGGMOQWsEmgxonjeKUGjN4j1oMqgtULMj7bfn6tlLD70PvpIdAMGeBfoxhxCCa7T2ELQHVgU1zRvBVRgP1oAx5hC0RqDJgOZ5owiF1izegyaD2oI13eRbP3hOdQCEF/z7f9yOO78I7jyh2YIbCNS8Rgiu0bpQQXtgVVDTvBFchfFgDRhjDkFrBJoMaJ43ilBozeI9aDKoLVzT3zR7+XPXwMmYegDWnHLHul1z3Q1wJ/S4kYU3ANS8Rgiu0bpQQXtgVVDTvBFchfFgDRhjDkFrBJoMaJ43ilBozeI9aDKoDdZ06Uh89G9LBVMPgPDCk/9xC/qcGpsNbkDNa4TgGq0LFbQHVgU1zRvBVRgP1oAx5hC0RqDJgOZ5owiF1izegyaD2mBN6s6bvfzZm+BULHgAhBechE8F+O4QN/RlZ5oMal4jBNdoXaigPbAqqGneCK7CeLAGjDGHoDUCTQY0zxtFKLRm8R40GdSGa/DUf8Vz18CbyuABWLPpjtVzj3Tb51K/P0I0w62Emg8hBNdoXaigPbAqqGneCK7CeLAGjDGHoDUCTQY0zxtFKLRm8R40GdQaNTvSXnuukZd80wIMHgBhzck/XvN4v+tGNKuh5kMIwTVaFypoD6wKapo3gqswHqwBY8whaI1AkwHN80YRCq1ZvAdNBrVmzR792tnLnrsd3oI0D4DwghPv2Ih+l8Cdp8cN+BBCcI3WhQraA6uCmuaN4CqMB2vAGHMIWiPQZEDzvFGEQmsW70GTQa1d0x+Pp/5LU4NFHQAhOwQ9bsCHEIJrtC5U0B5YFdQ0bwRXYTxYA8aYQ9AagSYDmueNIhRas3gPmgxq7ZrFvfOFRR8AQQ9BPzkEPoQQXKN1oYL2wKqgpnkjuArjwRowxhyC1gg0GdA8bxSh0JrFe9BkUGvXLP6dLyzpAAj6NcGux7dhrwW/MGxdqKAXglVBTfNGcBXGgzVgjDkErRFoMqB53ihCoTWL96DJoNao2ZH26Ne1PueXLPkACGtOvGP1Y/3cVanvXoQwo3Whgl4IVgU1zRvBVRgP1oAx5hC0RqDJgOZ5owiF1izegyaD2nBNf1Pa6wkbhr7aX4jdOgDG8992+xZc26lwldaFCnohWBXUNG8EV2E8WAPGmEPQGoEmA5rnjSIUWrN4D5oMaoM1Ay/yLIZlHQDh+Sfesa6fm5OD8CKEOcXAeiFYFdQ0bwRXYTxYA1oPuKA9sCqCpjUCTQY0zxtFKLRm8R40GdQWrsFHfddtmvby7lJY9gEwnnfC7ZtSP7e5T93+CDEfbgG9EKwKapo3gqswHqwBrQdc0B5YFUHTGoEmA5rnjSIUWrN4D5oMagvU7MB7bTPe8VvgL5vRDoAgv0/w6IMPbkpzaWNK6Vm4KXohWBXUNG8EV2E8WANaD7igPbAqgqY1Ak0GNM8bRSi0ZvEeNBnUptTcivfWpelJe26JP89fLqMegMjzfv9HG/u+24ALWR8uYh5qyOMtCa7CeLAGtB5wQXtgVQRNawSaDGieN4pQaM3iPWgyqGU1XdqKp/qr7Hf4xqbDbUWR7xgeeXzXhi716/DYrMOW++uFAb9QIbgK48Ea0HrABe2BVRE0rRFoMqB53ihCoTWL96DJoIaaHTDbktz23POq3fnKfims+AEowTPDmrQrrdmV+tUpyYEAfVqdwqcMxAoeDLwlwTVaD7igPbAqgqY1Ak0GNM8bRSi0ZvEeNOBWBLMJdH3a1nXd7K60x/bZyw7dDulnxv8DDKVunsWHvKcAAAAASUVORK5CYII=";
  let tabFaviconEntries = [];
  let tabFaviconStatus = null;
  let tabFaviconLoadKey = null;
  let tabFaviconLoadPromise = null;
  let tabFaviconApplySeq = 0;
  let tabFaviconAnimationTimer = null;
  let tabFaviconAnimationStartedAt = 0;
  let tabFaviconActivityOffset = 0;
  let tabFaviconLastActivityAt = 0;
  let tabFaviconRunningFrames = [];
  function escapeSvgAttr(value) {
    return String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  }
  function faviconBadgeSvg(status, originalDataUrl, frame = 0) {
    const opacity = status === "running" ? ' opacity="0.5"' : "";
    let badge = "";
    if (status === "running") {
      const angle = -90 + (frame % TAB_FAVICON_FRAME_COUNT) * (360 / TAB_FAVICON_FRAME_COUNT);
      badge = `<circle cx="16" cy="16" r="13" fill="none" stroke="white" stroke-width="5" opacity="0.9"/><circle cx="16" cy="16" r="13" fill="none" stroke="#2563eb" stroke-width="3.2" stroke-linecap="round" stroke-dasharray="62 20" transform="rotate(${angle} 16 16)"/>`;
    } else if (status === "success") {
      badge = '<circle cx="24" cy="24" r="7" fill="#22c55e" stroke="white" stroke-width="1.5"/><path d="m20.5 24 2.3 2.3 4.3-4.7" fill="none" stroke="white" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>';
    } else if (status === "error") {
      badge = '<circle cx="24" cy="24" r="7" fill="#dc2626" stroke="white" stroke-width="1.5"/><path d="M24 20.5v4.2" stroke="white" stroke-width="1.8" stroke-linecap="round"/><circle cx="24" cy="27.2" r="1" fill="white"/>';
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" data-webassist-favicon-badge="${TAB_FAVICON_SVG_MARKER}" width="32" height="32" viewBox="0 0 32 32"><image href="${escapeSvgAttr(originalDataUrl)}" width="32" height="32"${opacity}/>${badge}</svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }
  function isTabFaviconBadgeHref(href) {
    if (!href || !href.startsWith("data:image/svg+xml,")) return false;
    try { return decodeURIComponent(href.slice("data:image/svg+xml,".length)).includes(`data-webassist-favicon-badge="${TAB_FAVICON_SVG_MARKER}"`); }
    catch (e) { return false; }
  }
  function faviconMime(buffer, url) {
    const b = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 16));
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
    if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
    if (b[0] === 0x42 && b[1] === 0x4d) return "image/bmp";
    if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return "image/x-icon";
    const path = (() => { try { return new URL(url, location.href).pathname.toLowerCase(); } catch (e) { return ""; } })();
    if (path.endsWith(".svg")) return "image/svg+xml";
    if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
    if (path.endsWith(".gif")) return "image/gif";
    if (path.endsWith(".ico")) return "image/x-icon";
    return "image/png";
  }
  function bufferToDataUrl(buffer, mime) {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return `data:${mime};base64,${btoa(binary)}`;
  }
  function captureTabFavicons() {
    if (tabFaviconEntries.length) return;
    let links = [...document.querySelectorAll(TAB_FAVICON_SELECTOR)].filter((link) => !link.dataset.webassistStatus);
    if (!links.length) {
      const link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
      links = [link];
      tabFaviconEntries = [{ link, originalHref: null, created: true }];
      return;
    }
    tabFaviconEntries = links.map((link) => ({ link, originalHref: link.getAttribute("href"), created: false }));
  }
  function originalTabFaviconUrl() {
    const entry = tabFaviconEntries.find(({ originalHref }) => originalHref);
    if (!entry) return new URL("/favicon.ico", location.href).href;
    try { return new URL(entry.originalHref, location.href).href; } catch (e) { return entry.originalHref; }
  }
  function loadTabFaviconDataUrl(url) {
    if (/^data:image\//i.test(url)) return Promise.resolve(url);
    if (tabFaviconLoadKey === url && tabFaviconLoadPromise) return tabFaviconLoadPromise;
    tabFaviconLoadKey = url;
    tabFaviconLoadPromise = gmFetch(url, { responseType: "arraybuffer", timeout: 5000 })
      .then(async (res) => {
        if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : "?"}`);
        const buffer = await res.arrayBuffer();
        if (!buffer.byteLength) throw new Error("empty favicon");
        return bufferToDataUrl(buffer, faviconMime(buffer, url));
      })
      .catch(() => FALLBACK_TAB_FAVICON);
    return tabFaviconLoadPromise;
  }
  function stopTabFaviconAnimation() {
    if (tabFaviconAnimationTimer) clearTimeout(tabFaviconAnimationTimer);
    tabFaviconAnimationTimer = null;
    tabFaviconAnimationStartedAt = 0;
    tabFaviconActivityOffset = 0;
    tabFaviconLastActivityAt = 0;
    tabFaviconRunningFrames = [];
  }
  function prefersReducedTabMotion() {
    return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  function applyTabFaviconHref(status, href) {
    for (const entry of tabFaviconEntries) {
      if (!entry.link.isConnected) continue;
      if (entry.link.dataset.webassistStatus && !isTabFaviconBadgeHref(entry.link.getAttribute("href"))) continue;
      entry.link.dataset.webassistStatus = status;
      entry.link.dataset.webassistOriginalFaviconHref = entry.originalHref == null ? "" : entry.originalHref;
      if (entry.created) entry.link.dataset.webassistFaviconCreated = "true";
      entry.link.href = href;
    }
  }
  function currentTabFaviconFrame() {
    const elapsed = Math.max(0, Date.now() - tabFaviconAnimationStartedAt);
    return (Math.floor(elapsed / TAB_FAVICON_FRAME_MS) + tabFaviconActivityOffset) % tabFaviconRunningFrames.length;
  }
  function noteTabFaviconActivity() {
    if (tabFaviconStatus !== "running" || tabStatusMode !== "running" || !document.hidden || tabFaviconRunningFrames.length === 1) return;
    const now = Date.now();
    if (now - tabFaviconLastActivityAt < TAB_FAVICON_ACTIVITY_MIN_MS) return;
    tabFaviconLastActivityAt = now;
    tabFaviconActivityOffset++;
    if (tabFaviconRunningFrames.length > 1) {
      applyTabFaviconHref("running", tabFaviconRunningFrames[currentTabFaviconFrame()]);
    }
  }
  function scheduleTabFaviconAnimation() {
    if (tabFaviconAnimationTimer || !tabFaviconRunningFrames.length) return;
    const tick = () => {
      tabFaviconAnimationTimer = null;
      if (tabFaviconStatus !== "running" || tabStatusMode !== "running" || !document.hidden) return;
      applyTabFaviconHref("running", tabFaviconRunningFrames[currentTabFaviconFrame()]);
      tabFaviconAnimationTimer = setTimeout(tick, TAB_FAVICON_FRAME_MS);
    };
    tabFaviconAnimationTimer = setTimeout(tick, TAB_FAVICON_FRAME_MS);
  }
  function setTabFavicon(status) {
    stopTabFaviconAnimation();
    tabFaviconStatus = status;
    const seq = ++tabFaviconApplySeq;
    captureTabFavicons();
    const sourceUrl = originalTabFaviconUrl();
    loadTabFaviconDataUrl(sourceUrl).then((originalDataUrl) => {
      if (seq !== tabFaviconApplySeq || tabFaviconStatus !== status) return;
      if (status === "running") {
        tabFaviconRunningFrames = Array.from(
          { length: prefersReducedTabMotion() ? 1 : TAB_FAVICON_FRAME_COUNT },
          (_, frame) => faviconBadgeSvg(status, originalDataUrl, frame)
        );
        tabFaviconAnimationStartedAt = Date.now();
        applyTabFaviconHref(status, tabFaviconRunningFrames[currentTabFaviconFrame()]);
        if (tabFaviconRunningFrames.length > 1) scheduleTabFaviconAnimation();
      } else {
        applyTabFaviconHref(status, faviconBadgeSvg(status, originalDataUrl));
      }
    });
  }
  function restoreTabFavicon() {
    stopTabFaviconAnimation();
    tabFaviconStatus = null;
    tabFaviconApplySeq++;
    for (const entry of tabFaviconEntries) {
      const link = entry.link;
      if (!link.isConnected) continue;
      const owned = isTabFaviconBadgeHref(link.getAttribute("href"));
      delete link.dataset.webassistStatus;
      delete link.dataset.webassistOriginalFaviconHref;
      delete link.dataset.webassistFaviconCreated;
      if (!owned) continue;
      if (entry.created) link.remove();
      else if (entry.originalHref == null) link.removeAttribute("href");
      else link.setAttribute("href", entry.originalHref);
    }
    tabFaviconEntries = [];
  }
  function setManagedTabTitle(title) {
    appliedTabTitle = title;
    document.title = title;
  }
  function anyAgentRunning() {
    for (const st of convStates.values()) if (st.streaming) return true;
    return isInlineAgentStreaming();
  }
  function restoreTabStatus() {
    if (tabStatusMode) {
      tabStatusMode = null;
      setManagedTabTitle(origTitle);
    }
    restoreTabFavicon();
  }
  function syncTabStatus() {
    if (!document.hidden) {
      restoreTabStatus(); // 前台：立即恢复原标题和 favicon
      return;
    }
    if (anyAgentRunning()) {
      if (tabStatusMode === "result") restoreTabStatus(); // 新任务优先于上一次结果提示
      if (tabStatusMode !== "running") {
        pendingTabOutcome = null; // 从空闲/结果态进入运行态：开始新的并行任务批次
        origTitle = document.title; // 首次进入记录原标题（此后恢复用）
        tabStatusMode = "running";
        setManagedTabTitle(`[运行中] ${origTitle}`);
        setTabFavicon("running");
      }
    } else if (tabStatusMode === "running") {
      restoreTabStatus(); // 运行结束先恢复；最终结果由 reportTabRunOutcome 接管
    }
  }
  function reportTabRunOutcome(outcome) {
    if (outcome === "error") pendingTabOutcome = "error";
    else if (outcome === "success" && pendingTabOutcome !== "error") pendingTabOutcome = "success";
    if (document.hidden === false) {
      pendingTabOutcome = null;
      restoreTabStatus();
      return;
    }
    if (anyAgentRunning() || !pendingTabOutcome) return;
    const finalOutcome = pendingTabOutcome;
    restoreTabStatus();
    origTitle = document.title;
    tabStatusMode = "result";
    setManagedTabTitle(`${finalOutcome === "error" ? "[失败]" : "[完成]"} ${origTitle}`);
    setTabFavicon(finalOutcome);
  }
  // 切回本 tab 立即恢复原标题；切走且有运行中的会话则补上运行状态。
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) syncTabStatus();
    else restoreTabStatus();
  });
  function mutationTouchesTitle(mutation) {
    const target = mutation.target && mutation.target.nodeType === 1 ? mutation.target : mutation.target && mutation.target.parentElement;
    if (target && (target.tagName === "TITLE" || (target.closest && target.closest("title")))) return true;
    const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
    return nodes.some((node) => node.nodeType === 1 && (node.tagName === "TITLE" || (node.querySelector && node.querySelector("title"))));
  }
  function syncExternalTabTitle() {
    const current = document.title;
    if (!tabStatusMode) {
      origTitle = current;
      appliedTabTitle = null;
      return;
    }
    if (current === appliedTabTitle) return;
    origTitle = current; // SPA 在提示期间更新了真实标题：接管为新的恢复基线
    if (tabStatusMode === "running") setManagedTabTitle(`[运行中] ${origTitle}`);
    else {
      const result = pendingTabOutcome === "error" ? "error" : "success";
      setManagedTabTitle(`${result === "error" ? "[失败]" : "[完成]"} ${origTitle}`);
    }
    // head 替换会断开已接管的 icon 节点；清理旧引用并在新 head 上重新捕获/叠加。
    const status = tabStatusMode === "running" ? "running" : pendingTabOutcome === "error" ? "error" : "success";
    restoreTabFavicon();
    setTabFavicon(status);
  }
  if (document.documentElement) {
    new MutationObserver((mutations) => {
      if (mutations.some(mutationTouchesTitle)) syncExternalTabTitle();
    }).observe(document.documentElement, { childList: true, characterData: true, subtree: true });
  }
  function notify(message, type = "info") {
    let container = document.getElementById("webassist-toasts");
    if (!container) {
      container = el("div");
      container.id = "webassist-toasts";
      // 挂 html 下：软导航整 body 替换会清掉挂 body 的 toasts 容器（下一次 notify 会重建，但丢当前 toast）
      document.documentElement.appendChild(container);
    }
    const toast = el("div", "pc-toast" + (type && type !== "info" ? " pc-toast-" + type : ""));
    const msg = el("div", "pc-toast-msg");
    msg.textContent = String(message || "");
    const close = el("button", "pc-toast-close");
    close.textContent = "✕";
    close.title = "关闭";
    let removed = false;
    let timer = null;
    const remove = () => {
      if (removed) return;
      removed = true;
      if (timer) clearTimeout(timer);
      toast.classList.add("pc-toast-out");
      setTimeout(() => toast.remove(), 250);
    };
    close.addEventListener("click", remove);
    toast.append(msg, close);
    container.appendChild(toast);
    while (container.children.length > 4) container.firstElementChild.remove();
    const startTimer = () => {
      if (removed) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(remove, 3000);
    };
    toast.addEventListener("mouseenter", () => { if (timer) clearTimeout(timer); });
    toast.addEventListener("mouseleave", startTimer);
    startTimer();
    return toast;
  }
  // 自定义二次确认弹框（回调式）
  function openConfirm(message, onConfirm, confirmText, extraText, onExtra) {
    const overlay = document.getElementById("pc-confirm");
    if (!overlay) return;
    document.getElementById("pc-confirm-msg").textContent = message;
    const ok = document.getElementById("pc-confirm-ok");
    if (ok) ok.textContent = confirmText || "确认";
    const extra = document.getElementById("pc-confirm-extra");
    if (extra) {
      if (extraText) {
        extra.textContent = extraText;
        extra.classList.add("pc-show");
      } else {
        extra.classList.remove("pc-show");
      }
    }
    confirmCallback = onConfirm || null;
    confirmExtraCallback = onExtra || null;
    prepOverlayOpen(overlay);
    overlay.classList.add("pc-open");
  }
  // 弹窗关闭动画：overlay 加 .pc-closing 播淡出，结束后移除 .pc-open。WeakMap 管理定时器防快速重开竞态
  const overlayCloseTimers = new WeakMap();
  function animateOverlayClose(ov, duration = 160) {
    if (!ov || !ov.classList.contains("pc-open")) return;
    const t = overlayCloseTimers.get(ov);
    if (t) clearTimeout(t);
    ov.classList.add("pc-closing");
    overlayCloseTimers.set(ov, setTimeout(() => {
      overlayCloseTimers.delete(ov);
      ov.classList.remove("pc-closing", "pc-open");
    }, duration));
  }
  // 打开弹窗前调用：清除残留的关闭动画状态与定时器（快速重开时不残留、不误关）
  function prepOverlayOpen(ov) {
    if (!ov) return;
    const t = overlayCloseTimers.get(ov);
    if (t) clearTimeout(t);
    overlayCloseTimers.delete(ov);
    ov.classList.remove("pc-closing");
  }
  function closeConfirm() {
    const overlay = document.getElementById("pc-confirm");
    if (overlay) animateOverlayClose(overlay);
    confirmCallback = null;
    confirmExtraCallback = null;
  }
  // 解析快捷键配置：支持 "a"、"ctrl+shift+a"、"alt+space" 等格式；非法返回 null
  function parseShortcut(str) {
    const s = String(str || "").trim().toLowerCase();
    if (!s) return null;
    const spec = { ctrl: false, shift: false, alt: false, meta: false, key: "" };
    for (const part of s.split("+").map((p) => p.trim())) {
      if (part === "ctrl" || part === "control") spec.ctrl = true;
      else if (part === "shift") spec.shift = true;
      else if (part === "alt" || part === "option") spec.alt = true;
      else if (part === "meta" || part === "cmd" || part === "command" || part === "win") spec.meta = true;
      else if (part === "space") spec.key = " ";
      else if (part === "escape" || part === "enter" || part === "tab") spec.key = part;
      else if (part.length === 1) spec.key = part;
      else return null;
    }
    return spec.key ? spec : null;
  }
  // 面板关闭：先播淡出动画（180ms），结束后隐藏并清空相关状态（回到底部按钮/自动跟随）
  let panelCloseTimer = null;
  function closePanel() {
    const panel = document.getElementById("webassist-panel");
    if (!panel || !panel.classList.contains("pc-open")) return;
    clearTimeout(panelCloseTimer);
    panel.classList.add("pc-closing");
    panelCloseTimer = setTimeout(() => {
      panel.classList.remove("pc-closing", "pc-open");
      const btn = document.getElementById("pc-scroll-bottom");
      if (btn) btn.classList.remove("pc-show");
      getState(activeConvId).scrollPaused = false;
    }, 180);
  }
  function togglePanel() {
    const panel = document.getElementById("webassist-panel");
    if (panel) {
      const willOpen = !panel.classList.contains("pc-open");
      if (willOpen) {
        clearTimeout(panelCloseTimer);
        panel.classList.remove("pc-closing");
        panel.classList.add("pc-open");
        // 定位：拖拽过（panelPos）用摆放位置，否则基于 FAB 当前位置智能弹出
        positionPanel();
        // 面板从隐藏恢复可见：补折叠之前因不可见（scrollHeight 0）未能折叠的长 content；
        // 并重算滚动位置与「回到底部」按钮——display:none 期间 scrollHeight 为 0，
        // 初次挂载时的滚底/按钮判定会失真（历史多时打开面板停在顶部、按钮不出现），需在可见后纠正：
        // 未滚离过（scrollPaused=false）则滚到底部；随后刷新按钮显隐（离底才显示）
        requestAnimationFrame(() => {
          document.querySelectorAll(".pc-content-inner").forEach((el) => makeCollapsible(el));
          const list = messagesEl();
          if (list) {
            const convId = activeConvId;
            const st = getState(convId);
            if (!st.scrollPaused) {
              scrollToBottom(convId);
              settleAgentScroll(st, () => scrollToBottom(convId));
            }
            updateScrollBottomBtn();
          }
        });
      } else {
        closePanel();
      }
    }
  }
  // ---------- I1. 浮动布局（FAB 图标可拖动，位置持久化；面板按 FAB 位置智能弹出） ----------
  // FAB（图标）是唯一的拖拽对象：拖动自由移动，位置存 fabPos {x,y}（GM 跨域名共享）。
  // 面板是弹框：打开时基于 FAB 当前位置在可视区内合理定位（优先上方、放不下翻转下方），不跟随 FAB 移动。
  function clamp(v, lo, hi) {
    return Math.min(Math.max(v, lo), hi);
  }
  // 通用浮层定位：anchor 为触发元素/选区的 getBoundingClientRect（含 left/top/width/height/bottom），
  // 浮层水平居中于 anchor、垂直 prefer 方向优先（up=上方优先/翻转下方，down=下方优先/翻转上方），
  // 最后统一 clamp 在可视区内（8px 边距）——保证任何弹框/浮条出现时都完整可见。
  // 调用方需先让浮层显示（display 非 none）再调用，offsetWidth/Height 才是真实尺寸。
  function positionFloat(el, anchor, opts = {}) {
    const gap = opts.gap != null ? opts.gap : 6;
    const w = opts.width || el.offsetWidth || 0;
    const h = opts.height || el.offsetHeight || 0;
    const r = anchor || { left: 0, top: 0, width: 0, height: 0 };
    const rTop = r.top != null ? r.top : 0;
    const rBottom = r.bottom != null ? r.bottom : rTop + (r.height || 0);
    let x;
    let y;
    if (opts.side === "right" || opts.side === "left") {
      // 侧边对齐（选区右上/左上角工具条）：紧贴锚点右/左缘，放不下翻转另一侧；不遮挡选区本身。
      // 垂直方向：prefer:"down" 底部对齐（贴近选区下方，鼠标在下方时），否则顶部对齐（上方）
      if (opts.side === "right") {
        x = r.left + (r.width || 0) + gap;
        if (x + w > window.innerWidth - 8) x = r.left - w - gap;
      } else {
        x = r.left - w - gap;
        if (x < 8) x = r.left + (r.width || 0) + gap;
      }
      x = clamp(x, 8, Math.max(8, window.innerWidth - w - 8));
      if (opts.prefer === "down") {
        y = rBottom + gap;
        if (y + h > window.innerHeight - 8) y = rTop - h - gap;
      } else {
        y = rTop;
        if (y + h > window.innerHeight - 8) y = rBottom - h - gap;
      }
      y = clamp(y, 8, Math.max(8, window.innerHeight - h - 8));
    } else {
      x = clamp(r.left + r.width / 2 - w / 2, 8, Math.max(8, window.innerWidth - w - 8));
      if (opts.prefer === "down") {
        y = rBottom + gap;
        if (y + h > window.innerHeight - 8) y = rTop - h - gap;
      } else {
        y = rTop - h - gap;
        if (y < 8) y = rBottom + gap;
      }
      y = clamp(y, 8, Math.max(8, window.innerHeight - h - 8));
    }
    el.style.left = x + "px";
    el.style.top = y + "px";
    el.style.right = "auto";
    el.style.bottom = "auto";
  }
  function panelSize() {
    const panel = document.getElementById("webassist-panel");
    let w = 400;
    let h = Math.min(window.innerHeight * 0.7, 640);
    if (panel) {
      const r = panel.getBoundingClientRect();
      if (r.width > 0) {
        w = r.width;
        h = r.height;
      }
    }
    return { w, h };
  }
  // 面板（弹框）智能定位：垂直优先 FAB 上方（右缘对齐），上方放不下翻转到下方；
  // 水平优先右缘对齐、放不下左缘对齐；最后统一 clamp，保证完整在可视区内
  function positionPanelNearFab() {
    const panel = document.getElementById("webassist-panel");
    const fab = document.getElementById("webassist-fab");
    if (!panel || !fab) return;
    const { w, h } = panelSize();
    const fr = fab.getBoundingClientRect();
    const mx = w >= window.innerWidth - 4 ? 0 : 8; // 窄屏全宽时贴边（避免固定边距把面板挤出视口）
    const my = h >= window.innerHeight - 4 ? 0 : 8;
    let y = fr.top - h - 12;
    if (y < my) y = fr.bottom + 12;
    let x = fr.right - w;
    if (x < mx) x = fr.left;
    x = clamp(x, mx, Math.max(mx, window.innerWidth - w - mx));
    y = clamp(y, my, Math.max(my, window.innerHeight - h - my));
    panel.style.left = x + "px";
    panel.style.top = y + "px";
  }
  // 移动端键盘处理：iOS 键盘是覆盖层（布局视口不缩，输入被盖住）；Android 键盘虽缩布局视口，
  // 但 80vh 按最大视口单位算，地址栏可见时面板会超高。监听 visualViewport resize/scroll，
  // 算出键盘盖住的高度，把底栏面板整体抬到可视区内（footer 输入常驻键盘上方）。桌面端无键盘 → no-op。
  function updateMobileKeyboard() {
    const panel = document.getElementById("webassist-panel");
    if (!panel || !window.visualViewport) return;
    if (window.innerWidth > 480) {
      panel.style.bottom = "";
      panel.style.height = "";
      return;
    }
    const vv = window.visualViewport;
    const covered = Math.max(0, window.innerHeight - (vv.offsetTop + vv.height)); // 键盘盖住的高度
    if (covered > 1) {
      panel.style.bottom = covered + "px"; // 抬升面板，footer 到键盘上方
      panel.style.height = Math.max(240, Math.round(vv.height - 16)) + "px"; // 收窄到可视区内
    } else {
      panel.style.bottom = "";
      panel.style.height = "";
    }
  }
  // 面板定位统一入口：用户拖拽过（panelPos 已持久化）→ 用摆放位置（clamp 视口内）；
  // 否则智能定位（FAB 附近）。FAB 移动/resize 后也走这里，尊重用户摆放
  function positionPanel() {
    const panel = document.getElementById("webassist-panel");
    if (!panel) return;
    // 移动端（≤480px）：走媒体查询全宽底栏，忽略持久化的桌面拖拽位置/尺寸（内联样式会覆盖媒体查询）
    if (window.innerWidth <= 480) {
      panel.style.left = "";
      panel.style.top = "";
      panel.style.width = "";
      updateMobileKeyboard(); // bottom/height 交给键盘处理（无键盘 → 清空回媒体查询 80vh 底栏）
      updateScrollBottomBtn();
      return;
    }
    // 恢复持久化尺寸（resize 手柄调整过；clamp 到视口内，min 320×240）
    const ps = chatSettings.panelSize;
    if (ps && typeof ps.w === "number" && typeof ps.h === "number") {
      panel.style.width = clamp(ps.w, 320, Math.max(320, window.innerWidth - 16)) + "px";
      panel.style.height = clamp(ps.h, 240, Math.max(240, window.innerHeight - 16)) + "px";
    } else {
      panel.style.width = "";
      panel.style.height = "";
    }
    const p = chatSettings.panelPos;
    if (p && typeof p.x === "number") {
      const { w, h } = panelSize();
      const mx = w >= window.innerWidth - 4 ? 0 : 8; // 窄屏全宽时贴边（避免固定边距把面板挤出视口）
      const my = h >= window.innerHeight - 4 ? 0 : 8;
      panel.style.left = clamp(p.x, mx, Math.max(mx, window.innerWidth - w - mx)) + "px";
      panel.style.top = clamp(p.y, my, Math.max(my, window.innerHeight - h - my)) + "px";
    } else {
      positionPanelNearFab();
    }
    updateScrollBottomBtn(); // 完整重算：按钮显隐（离底显示；absolute 子元素自带右下角定位）
  }
  // 面板可拖动（header 手柄，含 logo/标题区）：可视区内自由移动，位置存 panelPos（GM 跨域）。
  // 与 FAB 拖动同模式：4px 阈值区分拖动/点击；header 上的按钮（☰/✚/⚙/✕）不触发拖动
  // 面板拖动已并入 makeDraggable（见 mountChat 调用点）
  // 面板可调宽高：右下角手柄拖动（min 320×240；宽/高 max 视口-16，保持完整可见）。
  // 尺寸持久化（panelSize，GM 跨域，与 panelPos 同模式）；拖动后消息区「回到底部」按钮坐标跟随刷新
  function makePanelResizable(panel) {
    const handle = el("button", "pc-panel-resize");
    handle.title = "拖动调整大小";
    panel.appendChild(handle);
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const sw = panel.offsetWidth;
      const sh = panel.offsetHeight;
      const sx = e.clientX;
      const sy = e.clientY;
      const onMove = (ev) => {
        panel.style.width = clamp(sw + (ev.clientX - sx), 320, Math.max(320, window.innerWidth - 16)) + "px";
        panel.style.height = clamp(sh + (ev.clientY - sy), 240, Math.max(240, window.innerHeight - 16)) + "px";
      };
      const removeMask = withDragMask(); // 拖拽遮罩：防止拖动期间鼠标移出面板时 mouseup 丢失（与预览浮层同源问题）
      const onUp = () => {
        removeMask();
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        chatSettings.panelSize = { w: panel.offsetWidth, h: panel.offsetHeight };
        saveSettings({ panelSize: chatSettings.panelSize });
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
    });
  }
  // 恢复 FAB 持久化位置（clamp 到当前视口，兼容不同页面可视区大小）
  function applyFabPos() {
    const fab = document.getElementById("webassist-fab");
    if (!fab) return;
    const p = chatSettings.fabPos;
    if (p && typeof p.x === "number") {
      const fw = fab.offsetWidth || 54;
      const fh = fab.offsetHeight || 54;
      fab.style.left = clamp(p.x, 0, Math.max(0, window.innerWidth - fw)) + "px";
      fab.style.top = clamp(p.y, 0, Math.max(0, window.innerHeight - fh)) + "px";
      fab.style.right = "auto";
      fab.style.bottom = "auto";
    } else {
      fab.style.left = "";
      fab.style.top = "";
      fab.style.right = "";
      fab.style.bottom = "";
    }
  }
  // FAB（图标）拖动：位移超阈值（4px）才算拖动，自由移动并持久化；
  // 拖动结束时记录时间戳，随后 500ms 内的 click 视为拖动残留被忽略（区分拖动 vs 点击，避免误开面板）
  let lastFabDragEnd = 0;
  // FAB 拖动已并入 makeDraggable（见 mountChat 调用点）
  // ---------- I1.5. 宿主站点让位 + 选中动作快捷键 + 标注分档降级 ----------
  // 宿主站点（如微信读书）自行实现了选中交互（划线/笔记）：设置中让位后隐藏本脚本选区操作条，
  // 改用快捷键触发翻译/高亮/注释（默认 alt+t / alt+y / alt+n，可配置）。
  // 标注能力按页面文本可定位性分档降级：稳定 DOM 文本完整持久化；碎片文本仅会话内有效；
  // canvas 等无文本节点场景仅保留纯文本翻译。
  function hostTakesSelection() {
    try {
      return localStorage.getItem(LS_HOST_SELECTION) === "1";
    } catch (e) {
      return false;
    }
  }
  // 页面文本可标注性分档：2=稳定 DOM 文本（完整持久化恢复）/ 1=碎片化文本（仅会话内，恢复可能失败）/ 0=无文本节点（canvas 等，仅纯文本翻译）
  function getTextLocatability() {
    const runs = buildTextRuns();
    if (!runs.length) return 0;
    let total = 0;
    for (const r of runs) total += r.text.length;
    // 平均每文本节点 <1.25 字符 → 逐字/逐词碎片渲染，mark 包裹易破坏站点结构，仅会话内有效
    if (total > 0 && runs.length / total > 0.8) return 1;
    return 2;
  }
  // 操作完成后清空选区与上下文快照：标注/翻译已持久化，无需再保留选中；
  // 否则选区残留会让浮条（wa-sel-bar）重新出现，造成「操作后又弹工具条」的困扰。
  // range 快照在操作前已 clone，清理不影响后续异步（如翻译请求）
  function clearSelectionState() {
    pageSelection = null;
    hideSelBar();
    updateSelectionBar();
    try {
      const s = window.getSelection();
      if (s) s.removeAllRanges();
    } catch (e) {}
  }
  // 选区动作统一入口（选区浮条按钮 / 快捷键共用）：translate / highlight / note
  function runSelectionAction(act) {
    const sel = getEffectiveSelection();
    if (!sel) {
      notify("请先在页面上选中文本", "warn");
      return;
    }
    hideSelBar();
    const loc = getTextLocatability();
    if (act === "translate") {
      openXlateCard(sel); // 内部已处理无 range / 文本不可定位时的纯文本降级
      clearSelectionState();
      return;
    }
    if (act === "highlight") {
      if (loc === 0) {
        notify("该站点文本无法 DOM 标注（可能为画布渲染），不支持高亮", "warn");
        return;
      }
      const hlColor = WA_HL_ORDER.includes(chatSettings.hlColor) ? chatSettings.hlColor : "yellow";
      const r = sel.range ? addAnnotationFromRange(sel.range, { type: "highlight", color: hlColor }) : null;
      notify(r && r.ok ? `✅ ${r.message}` : (r ? r.error : "请先在页面上选中文本"), r && r.ok ? "success" : "warn");
      if (r && r.ok) clearSelectionState(); // 标注成功才清（失败保留选区便于重新操作）
      return;
    }
    if (act === "note") {
      if (loc === 0) {
        notify("该站点文本无法 DOM 标注（可能为画布渲染），不支持注释", "warn");
        return;
      }
      if (sel.range) {
        openNoteDialog({ mode: "new", sel });
        clearSelectionState(); // 弹窗已持有快照；选区清掉避免浮条再弹
      } else notify("请先在页面上选中文本", "warn");
    }
  }
  // 选中动作快捷键：翻译/高亮/注释（默认 alt+t / alt+y / alt+n，设置可改）。capture 模式优先于页面处理
  function bindSelectionShortcuts() {
    document.addEventListener(
      "keydown",
      (e) => {
        const specs = [
          ["translate", chatSettings.selTranslateKey],
          ["highlight", chatSettings.selHighlightKey],
          ["note", chatSettings.selNoteKey],
        ];
        for (const [act, raw] of specs) {
          const spec = parseShortcut(raw || "");
          if (!spec) continue;
          if (
            e.ctrlKey !== spec.ctrl ||
            e.shiftKey !== spec.shift ||
            e.altKey !== spec.alt ||
            e.metaKey !== spec.meta ||
            String(e.key).toLowerCase() !== spec.key
          ) {
            continue;
          }
          e.preventDefault();
          runSelectionAction(act);
          return;
        }
      },
      true
    );
  }
  // 全局快捷键监听（mountChat 挂载守卫保证只注册一次；capture 模式优先于页面处理）
  function bindShortcut() {
    document.addEventListener(
      "keydown",
      (e) => {
        // 输入场景不触发，避免干扰打字（含输入法组合中：isComposing / keyCode 229）
        if (e.isComposing || e.keyCode === 229) return;
        const t = e.target;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
        // 弹窗/弹层打开时不切换面板：设置/确认/工具/注释等模态场景，快捷键不抢焦点
        // （否则焦点落在弹窗内按钮/复选框上时按快捷键会把底下主面板 toggle 关掉，"页面消失"）
        if (document.querySelector(".pc-overlay.pc-open")) return;
        const spec = parseShortcut(chatSettings.shortcutKey || "a");
        if (!spec) return;
        if (
          e.ctrlKey !== spec.ctrl ||
          e.shiftKey !== spec.shift ||
          e.altKey !== spec.alt ||
          e.metaKey !== spec.meta ||
          String(e.key).toLowerCase() !== spec.key
        ) {
          return;
        }
        e.preventDefault();
        togglePanel();
      },
      true
    );
  }
  // Esc 关闭弹层（二次确认框 / 设置弹窗 / 会话下拉 / 消息编辑态取消）
  function bindEscapeClose() {
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape") return;
        // 截图 lightbox 打开时：Esc 完全交给 lightbox 自身处理（先于面板最小化等逻辑，
        // 否则本监听先执行会把面板一起关掉，lightbox 的 stopPropagation 也拦不住已执行的监听）
        if (document.querySelector(".wa-shot-lb")) return;
        // 页面内预览（全屏 overlay）：Esc 交给预览自身处理（openInlinePreview 已绑定 Esc 关闭），
        // 不落入面板最小化——否则在预览 HTML 里按 Esc 会把整个 web agent 关掉
        if (document.querySelector(".wa-inline-preview")) return;
        // HTML 预览浮层打开：Esc 关闭浮层而非最小化面板
        const frameBox = document.querySelector(".wa-html-frame-box");
        if (frameBox && frameBox.style.display !== "none") {
          e.preventDefault();
          closeHtmlFramePreviewBox(frameBox);
          return;
        }
        const bubble = document.getElementById("wa-ann-bubble");
        if (bubble && bubble.style.display !== "none") {
          e.preventDefault();
          hideAnnBubble();
          return;
        }
        const selBar = document.getElementById("wa-sel-bar");
        if (selBar && selBar.style.display !== "none") {
          e.preventDefault();
          hideSelBar();
          return;
        }
        const hlActs = document.getElementById("wa-hl-acts");
        if (hlActs && hlActs.style.display !== "none") {
          e.preventDefault();
          hideHlActs();
          return;
        }
        const xb = document.getElementById("wa-xlate-bubble");
        if (xb && xb.style.display !== "none") {
          e.preventDefault();
          hideXlateBubble();
          return;
        }
        const xc = document.getElementById("wa-xlate-card");
        if (xc && xc.style.display !== "none") {
          e.preventDefault();
          hideXlateCard();
          return;
        }
        const noteOv = document.getElementById("wa-note-dialog");
        if (noteOv && noteOv.classList.contains("pc-open")) {
          e.preventDefault();
          closeNoteDialog();
          return;
        }
        const confirmEl = document.getElementById("pc-confirm");
        if (confirmEl && confirmEl.classList.contains("pc-open")) {
          e.preventDefault();
          closeConfirm();
          return;
        }
        const settingsEl = document.getElementById("pc-settings");
        if (settingsEl && settingsEl.classList.contains("pc-open")) {
          // 焦点在设置表单内可编辑元素时：第一下 Esc 只失焦（二级 Esc），不弹关闭确认——
          // 编辑中按 Esc 属于误触，直接弹确认会把页面"关掉"；第二下（焦点已离开）才走下方关闭。
          // IME 组合中不抢 Esc（组合未结束，交给输入法取消，失焦会丢组合文字）
          const se = e.target;
          if (
            se &&
            se.closest &&
            se.closest("#pc-settings") &&
            (se.tagName === "INPUT" || se.tagName === "TEXTAREA" || se.tagName === "SELECT" || se.isContentEditable)
          ) {
            e.preventDefault();
            if (!e.isComposing && e.keyCode !== 229) se.blur();
            return;
          }
          // 强交互：Esc 不直接关闭设置，先二次确认（编辑中误关可能丢失改动）。
          // 「不再提醒」后跳过确认——自动保存保证不丢，纯告知机制
          e.preventDefault();
          if (gmGet("wa_no_save_hint", false)) {
            closeSettings();
          } else {
            openConfirm("确认关闭设置？已填写的配置会自动保存。", () => {
              closeSettings();
            }, "确认关闭", "不再提醒", () => {
              gmSet("wa_no_save_hint", true);
              closeSettings();
            });
          }
          return;
        }
        const toolsEl = document.getElementById("wa-tools-dialog");
        if (toolsEl && toolsEl.classList.contains("pc-open")) {
          e.preventDefault();
          closeToolsDialog();
          return;
        }
        const ic = document.getElementById("wa-inline-chat");
        if (ic && ic.style.display !== "none") {
          e.preventDefault();
          requestCloseInlineChat();
          return;
        }
        const dd = document.getElementById("wa-conv-dropdown");
        if (dd && dd.classList.contains("pc-open")) {
          e.preventDefault();
          closeConvList();
          return;
        }
        if (getState(activeConvId).editingId) {
          // 消息编辑态：Esc 取消编辑，恢复原样
          e.preventDefault();
          getState(activeConvId).editingId = null;
          renderMessages(activeConvId, { preserveScroll: true });
          return;
        }
        // 焦点在面板内可编辑元素（输入框/编辑器）时：Esc 不最小化面板，只失焦——
        // 二级 Esc：第一下离开输入框（避免输入中误关），第二下（焦点已离开）走下方最小化逻辑。
        // IME 组合输入中不抢 Esc（组合未结束，交给输入法取消，失焦会丢组合文字）。
        //（消息编辑/设置等已有专属 Esc 语义的分支在其上，不受影响）
        const et = e.target;
        if (
          et &&
          et.closest &&
          et.closest("#webassist-root") &&
          (et.tagName === "INPUT" || et.tagName === "TEXTAREA" || et.tagName === "SELECT" || et.isContentEditable)
        ) {
          e.preventDefault();
          if (!e.isComposing && e.keyCode !== 229) et.blur();
          return;
        }
        // 主面板打开时：Esc 最小化（流式中同样允许——FAB 转圈指示运行状态）
        const panelEl = document.getElementById("webassist-panel");
        if (panelEl && panelEl.classList.contains("pc-open")) {
          e.preventDefault();
          togglePanel();
          return;
        }
      },
      true
    );
  }
  // Enter 确认键：确认框触发确认；设置弹窗单行输入框保存；消息编辑态 Ctrl/Cmd+Enter 保存
  function bindEnterKeys() {
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Enter") return;
        // 注释弹窗：Ctrl/Cmd+Enter 保存注释（裸 Enter 在 textarea 里换行）
        const noteOv = document.getElementById("wa-note-dialog");
        if (noteOv && noteOv.classList.contains("pc-open")) {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            saveNoteDialog();
          }
          return;
        }
        const confirmEl = document.getElementById("pc-confirm");
        if (confirmEl && confirmEl.classList.contains("pc-open")) {
          e.preventDefault();
          const ok = document.getElementById("pc-confirm-ok");
          if (ok) ok.click();
          return;
        }
        const settingsEl = document.getElementById("pc-settings");
        if (settingsEl && settingsEl.classList.contains("pc-open")) {
          // Ctrl/Cmd+Enter 任意位置保存全部设置；单行输入框裸 Enter 保存。
          // 只保存不关闭——设置是实时自动保存的，Enter 只是触发立即保存，关闭走 ✕/Esc
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            applySettingsLive();
            return;
          }
          const t = e.target;
          if (t && t.tagName === "INPUT" && settingsEl.contains(t)) {
            e.preventDefault();
            applySettingsLive();
          }
          return;
        }
        // 消息编辑态：Ctrl/Cmd+Enter 保存（裸 Enter 保持换行）
        if (getState(activeConvId).editingId && (e.ctrlKey || e.metaKey)) {
          const ta = document.querySelector(".pc-edit-input");
          if (ta) {
            e.preventDefault();
            const m = currentConv().messages.find((x) => x.id === getState(activeConvId).editingId);
            if (m) saveEdit(m, ta);
          }
        }
      },
      true
    );
  }
  // 切换激活会话的子树显隐：后台会话 DOM 原样保留（其流式打字机继续写自己的子树），仅显示/隐藏
  function showSessionSubtree(convId) {
    const host = document.getElementById("pc-msgs-content");
    if (!host) return;
    for (const d of host.children) d.classList.toggle("pc-active", d.dataset.conv === convId);
  }
  // ---------- 会话列表下拉（切换 / 重命名 / 删除；运行中可切换/新建——并行语义） ----------
  // ---- I1.5.1 会话列表下拉（并行切换/重命名/删除） ----
  function toggleConvList() {
    const dd = document.getElementById("wa-conv-dropdown");
    if (!dd) return;
    if (dd.classList.contains("pc-open")) closeConvList();
    else openConvList();
  }
  function openConvList() {
    renderConvList();
    const dd = document.getElementById("wa-conv-dropdown");
    const btn = document.getElementById("wa-conv-btn");
    if (!dd) return;
    dd.classList.add("pc-open"); // 先显示再定位（offsetWidth/Height 真实）
    if (btn) {
      // 居中于 ☰ 按钮、下方优先（放不下翻转上方）、统一 clamp 视口
      positionFloat(dd, btn.getBoundingClientRect(), { gap: 6, prefer: "down" });
    }
  }
  function closeConvList() {
    const dd = document.getElementById("wa-conv-dropdown");
    if (dd) dd.classList.remove("pc-open");
  }
  function renderConvList() {
    const list = document.getElementById("wa-conv-list");
    if (!list) return;
    // 固定顺序：按创建时间升序（新会话排在末尾），不因对话活跃度跳动；缺失 createdAt 的旧数据兜底为 0
    const ids = Object.keys(convData.conversations).sort(
      (a, b) => (convData.conversations[a].createdAt || 0) - (convData.conversations[b].createdAt || 0)
    );
    suppressRenameBlur = true; // innerHTML="" 会同步触发聚焦重命名输入的 blur——抑制其提交，重渲染后按 renamingConv 重建输入框
    list.innerHTML = "";
    suppressRenameBlur = false;
    // 兜底清理孤儿子树：已删除会话的残留 DOM（如竞态窗口内 find-or-create 的幽灵子树）
    const host = document.getElementById("pc-msgs-content");
    if (host) {
      for (const sub of host.querySelectorAll(".pc-msgs-session")) {
        if (!convData.conversations[sub.dataset.conv]) sub.remove();
      }
    }
    if (!ids.length) {
      const empty = el("div", "wa-conv-empty");
      empty.textContent = "暂无会话";
      list.appendChild(empty);
      return;
    }
    for (const id of ids) {
      const c = convData.conversations[id];
      const item = el("div", "wa-conv-item" + (id === activeConvId ? " pc-active" : ""));
      item.dataset.conv = id;
      const dot = el("span", "wa-conv-dot");
      // 进行中的重命名态：重建为该会话的输入框（值取自 renamingConv，绑定与主动重命名一致，仅恢复焦点不重选）。
      // 否则 renderConvList 重渲染（自动命名/删除/新建触发）会摧毁重命名输入——用户感知为「点击重命名会消失」
      const renaming = renamingConv && renamingConv.id === id;
      const title = el(renaming ? "input" : "div", renaming ? "wa-conv-input" : "wa-conv-title");
      if (renaming) {
        title.maxLength = 60;
        title.value = renamingConv.value;
        bindRenameInput(title, id, false);
      } else {
        title.textContent = c.title;
        title.title = "双击重命名";
      }
      const status = el("span", "wa-conv-status");
      const btnR = el("button", "pc-icon-btn");
      btnR.innerHTML = svgIcon("edit");
      btnR.title = "重命名";
      const btnD = el("button", "pc-icon-btn");
      btnD.innerHTML = svgIcon("trash");
      btnD.title = "删除会话";
      item.append(dot, title, status, btnR, btnD);
      // 点击「已完成」圆点：消除完成标记（stopPropagation 不触发下方 250ms 切 tab 逻辑）
      dot.addEventListener("click", (e) => {
        e.stopPropagation();
        const st = convStates.get(id);
        if (st && st.finishedUnseen) {
          st.finishedUnseen = false;
          refreshConvBadge(id, item);
        }
      });
      // 单击延迟 250ms 激活（给双击重命名留判定窗口）；双击取消激活。
      // 点击重命名输入框不进入此流程：输入框在 item 内，点击定位光标会冒泡到 item，
      // 否则 250ms 后列表被关闭——重命名时列表「消失」的根因
      let clickTimer = null;
      item.addEventListener("click", (e) => {
        if (e.target && e.target.closest && e.target.closest(".wa-conv-input")) return;
        if (clickTimer) clearTimeout(clickTimer);
        clickTimer = setTimeout(() => {
          if (id !== activeConvId) switchTab(id); // 并行：运行中也可切换（后台会话继续跑）
          closeConvList();
        }, 250);
      });
      item.addEventListener("dblclick", () => {
        if (clickTimer) {
          clearTimeout(clickTimer);
          clickTimer = null;
        }
      });
      if (!renaming) {
        title.addEventListener("dblclick", (e) => {
          e.stopPropagation();
          if (clickTimer) {
            clearTimeout(clickTimer);
            clickTimer = null;
          }
          startRenameConv(id, title);
        });
      }
      btnR.addEventListener("click", (e) => {
        e.stopPropagation();
        if (clickTimer) {
          clearTimeout(clickTimer);
          clickTimer = null;
        }
        startRenameConv(id, title);
      });
      btnD.addEventListener("click", (e) => {
        e.stopPropagation();
        requestDeleteConv(id);
      });
      refreshConvBadge(id, item);
      list.appendChild(item);
    }
  }
  // 轻量更新列表项运行状态（runAgent 起止 / enqueue / stopRun 时调用；打字机 delta 不触发）
  function refreshConvBadge(id, itemEl) {
    const elItem = itemEl || document.querySelector('.wa-conv-item[data-conv="' + id + '"]');
    if (!elItem) return;
    const dot = elItem.querySelector(".wa-conv-dot");
    if (!dot) return;
    const st = convStates.get(id);
    const running = !!(st && st.streaming);
    const done = !running && !!(st && st.finishedUnseen); // 运行中优先：完成标记在后台跑完且未被查看时显示
    dot.classList.toggle("pc-running", running);
    dot.classList.toggle("pc-done", done);
    dot.title = running ? "运行中" : done ? "已完成（点击消除）" : "";
    const statusEl = elItem.querySelector(".wa-conv-status");
    if (statusEl) {
      statusEl.textContent = running ? "进行中" : done ? "已完成" : "";
      statusEl.classList.toggle("pc-show", running || done);
      statusEl.classList.toggle("pc-done", done);
    }
  }
  function switchTab(convId) {
    const conv = convData.conversations[convId];
    if (!conv || convId === activeConvId) return;
    const stDst = getState(convId);
    if (stDst) stDst.finishedUnseen = false; // 切到该会话即视为已查看，清除「已完成」标记
    const input = document.getElementById("pc-input");
    const list = messagesEl();
    // 1. 保存旧会话 UI 态（滚动位置 / 输入草稿 / 取消编辑态）
    const prevSt = getState(activeConvId);
    if (list) prevSt.scrollTop = list.scrollTop;
    if (input) prevSt.draft = input.value;
    if (prevSt.editingId) {
      prevSt.editingId = null;
      renderMessages(activeConvId);
    }
    // 2. 激活指针（单点同步持久化镜像 currentId，刷新恢复依赖）
    setActiveConv(convId);
    // 3. 子树显隐（后台会话 DOM 原样保留，其流式打字机继续写自己的子树）
    showSessionSubtree(convId);
    // 4. 懒渲染：目标子树从未渲染且有历史
    const elSub = msgsContentEl(convId);
    if (elSub && !elSub.firstChild && conv.messages.length) renderMessages(convId);
    // 5. 标题 + 标签栏 active
    const titleEl = document.getElementById("pc-title");
    if (titleEl) titleEl.textContent = conv.title;
    // 6. 恢复输入草稿 + 发送按钮/回到底部按钮状态
    const st = getState(convId);
    if (input) {
      input.value = st.draft || "";
      autoResize(input);
    }
    updateSendBtn();
    updateScrollBottomBtn();
    // 7. 恢复滚动位置（clamp 到当前子树高度）
    if (list) {
      const maxTop = list.scrollHeight - list.clientHeight;
      list.scrollTop = Math.min(st.scrollTop || list.scrollHeight, Math.max(0, maxTop));
    }
    refreshAttachStrip(convId); // 切换会话：已渲染会话不触发 renderMessages，此处补刷新缩略条
    updateStatsBar(); // 切换会话：用量总览切到目标会话统计
    saveConversations();
  }
  function requestDeleteConv(id) {
    const c = convData.conversations[id];
    if (!c) return;
    // 确认框为最终确认层（z-index 高于会话列表），列表可保持打开——删除确认后由 deleteConv 刷新列表项
    const st = convStates.get(id);
    if (st && st.streaming) {
      openConfirm(
        `会话「${c.title}」正在运行，删除将中止运行且不可恢复。确认删除？`,
        () => {
          stopRun(id);
          setTimeout(() => deleteConv(id), 100); // 等 abort 传导后清理
        },
        "确认删除"
      );
    } else {
      openConfirm(`确认删除会话「${c.title}」？此操作不可恢复。`, () => deleteConv(id), "确认删除");
    }
  }
  // 进行中的重命名态：{ id, value }。renderConvList 重渲染列表时据此把该会话的标题重建为输入框，
  // 避免自动命名/删除/新建触发的重渲染摧毁重命名输入；提交/取消后清空
  let renamingConv = null;
  // renderConvList 重渲染期间抑制重命名输入的 blur 提交：innerHTML="" 移除聚焦输入时
  // Chrome 会同步触发 blur 且 isConnected 仍为 true（无法据此区分用户失焦）——用标志区分
  let suppressRenameBlur = false;
  // 重命名输入统一绑定（startRenameConv 主动重命名 / renderConvList 重建重命名态共用）。
  // focusNow=true：聚焦+全选（用户刚点击重命名）；false（重建路径）：仅恢复焦点，不打断继续输入
  function bindRenameInput(input, id, focusNow) {
    renamingConv = { id, value: input.value };
    input.maxLength = 60;
    // 实时同步值到 renamingConv（重建时按用户最新输入重建，不丢已敲字符）
    input.addEventListener("input", () => {
      if (renamingConv && renamingConv.id === id) renamingConv.value = input.value;
    });
    // focus 延迟到下一帧：renderConvList 重建路径在 item.append 之前调用 bindRenameInput，
    // 未挂载元素的 focus() 无效；rAF 后元素已在文档中
    if (focusNow) {
      requestAnimationFrame(() => {
        input.focus();
        input.select();
      });
    } else {
      requestAnimationFrame(() => input.focus());
    }
    let cancelled = false;
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        input.blur();
      } else if (e.key === "Escape") {
        cancelled = true;
        input.blur();
      }
    });
    input.addEventListener("blur", () => {
      // 重渲染摧毁输入（innerHTML="" 同步触发 blur，isConnected 仍为 true 无法区分）→ 保留 renamingConv，
      // renderConvList 会按 renamingConv 重建输入框；用户失焦（点击别处/Enter/Escape）才走提交/取消
      if (suppressRenameBlur) return;
      if (renamingConv && renamingConv.id === id) renamingConv = null;
      if (!convData.conversations[id]) return; // 会话已删除：deleteConv 已重渲染，无需再渲染
      const val = input.value.trim();
      if (!cancelled && val) {
        const name = val.slice(0, 40);
        convData.conversations[id].title = name;
        convData.conversations[id].updatedAt = Date.now();
        saveConversations();
        const t = document.getElementById("pc-title");
        if (t && id === convData.currentId) t.textContent = name;
      }
      // 提交/取消后重渲染：输入框还原为标题（renamingConv 已清，重建路径不会再造 input）
      renderConvList();
    });
    return input;
  }
  function startRenameConv(id, titleEl) {
    const input = el("input", "wa-conv-input");
    input.value = convData.conversations[id].title;
    titleEl.replaceWith(input);
    bindRenameInput(input, id, true);
  }
  function deleteConv(id) {
    if (renamingConv && renamingConv.id === id) renamingConv = null; // 被删会话不再保留重命名态
    // 运行中会话：等待 abort 传导后自然结束（streaming 置 false 再删），
    // 避免竞态下 runAgent 仍存活、为已删会话重建幽灵子树；工具挂起时最长等 60s 超时兜底
    const st = convStates.get(id);
    if (st && st.streaming) {
      setTimeout(() => deleteConv(id), 200);
      return;
    }
    const isActive = id === activeConvId;
    const ids = Object.keys(convData.conversations).sort(
      (a, b) => convData.conversations[b].updatedAt - convData.conversations[a].updatedAt
    );
    const next = isActive ? ids.find((x) => x !== id) : null;
    // 先切到 next（完整 switchTab 契约：恢复 next 的草稿/滚动/按钮态/子树显隐），再删当前会话
    if (isActive && next) switchTab(next);
    delete convData.conversations[id];
    convStates.delete(id); // 清理运行状态（含未清的打字机定时器由节点移除兜底）
    snapshotCaches.delete(id); // 清理会话快照索引
    // 移除该会话的消息子树 DOM
    const host = document.getElementById("pc-msgs-content");
    if (host) {
      const sub = host.querySelector('.pc-msgs-session[data-conv="' + id + '"]');
      if (sub) sub.remove();
    }
    if (isActive && !next) {
      newConversation(); // 无会话时自动新建（内部已清输入框/子树/草稿）
      return;
    }
    saveConversations();
    renderConvList(); // 实时刷新会话列表（列表打开时删除项即时消失；关闭状态渲染无害，下次打开再刷）
  }
  // ---- I1.5.2 消息渲染：用户/助手/编辑/转向标记 ----
  function createUserMessageView(container, message, options = {}) {
    const wrap = el("div", "pc-msg pc-user" + (options.variant === "inline" ? " wa-inline-message" : ""));
    wrap.dataset.mid = message.id;
    const bubble = el("div", "pc-bubble");
    const actions = el("div", "pc-actions" + (options.variant === "inline" ? " wa-inline-actions" : ""));
    if (options.editing) {
      wrap.classList.add("pc-editing");
      const textarea = el("textarea", "pc-edit-input");
      textarea.value = message.content || "";
      textarea.rows = 3;
      bubble.appendChild(textarea);
      actions.appendChild(makeActBtn("check", "保存并重新生成", () => options.onSave && options.onSave(textarea)));
      actions.appendChild(makeActBtn("x", "取消", () => options.onCancel && options.onCancel()));
      wrap.append(bubble, actions);
      container.appendChild(wrap);
      return { wrap, bubble, actions, textarea };
    }
    bubble.textContent = message.content || "";
    if (message.steer) {
      const tag = el("span", "pc-steer-tag");
      tag.textContent = "转向";
      bubble.appendChild(tag);
    }
    if (options.onEdit) actions.appendChild(makeActBtn("edit", "编辑并重新生成", options.onEdit));
    if (options.showCopy) actions.appendChild(makeActBtn("copy", "复制", (button) => copyText(message.content || "", button)));
    wrap.append(bubble, actions);
    container.appendChild(wrap);
    return { wrap, bubble, actions, textarea: null };
  }

  function createAssistantMessageView(container, message, options = {}) {
    const streaming = !!options.streaming;
    const inline = options.variant === "inline";
    const wrap = el("div", "pc-msg pc-ai" + (inline ? " wa-inline-message" : ""));
    wrap.dataset.mid = message.id;
    const bubble = el("div", "pc-bubble");
    const toolCalls = message.toolCalls || [];
    const traceRoot = buildTraceRoot(streaming ? "◉ 正在处理" : "✓ 完成", streaming ? "" : `${toolCalls.length} tools`, !streaming);
    if (!streaming) {
      const hasTrace = (message.reasoning && message.reasoning.trim()) || toolCalls.length;
      if (hasTrace) {
        if (message.reasoning && message.reasoning.trim()) appendThinkStep(traceRoot.body, message.reasoning, message.reasoning);
        for (const tc of toolCalls) appendToolStep(traceRoot.body, tc, tc.result || "", null);
      } else {
        traceRoot.trace.style.display = "none";
      }
    }
    const content = el("div", "pc-content");
    const inner = el("div", "pc-content-inner");
    if (!streaming && message.content) inner.innerHTML = renderMarkdown(message.content);
    content.appendChild(inner);
    if (!streaming && !message.content) content.style.display = "none";
    const shotBox = el("div", "wa-shot-box");
    bubble.append(traceRoot.trace, content, shotBox);
    const actions = el("div", "pc-actions" + (inline ? " wa-inline-actions" : ""));
    actions.appendChild(makeActBtn("copy", "复制", (button) => copyText(message.content || "", button)));
    if (options.onRegenerate) actions.appendChild(makeActBtn("refresh", "重新生成", options.onRegenerate));
    if (options.onFork) actions.appendChild(makeActBtn("fork", "分支", options.onFork));
    wrap.append(bubble, actions);
    container.appendChild(wrap);
    if (!streaming) {
      for (const tc of toolCalls) {
        if (tc.name === "take_screenshot" && typeof tc.result === "string" && tc.result.includes("__screenshot")) {
          try {
            const meta = JSON.parse(tc.result);
            if (meta && meta.thumbUrl) appendScreenshotCard({ shotBox }, meta, null);
          } catch (e) {}
        }
        if (tc.name === "create_file" && typeof tc.result === "string") {
          try {
            const meta = JSON.parse(tc.result);
            if (meta && meta.__file && meta.ok) appendFileCard({ shotBox }, meta);
          } catch (e) {}
        }
      }
      if (message.content) makeCollapsible(inner);
    }
    return {
      wrap,
      trace: traceRoot.trace,
      traceBody: traceRoot.body,
      traceStatus: traceRoot.status,
      traceMeta: traceRoot.meta,
      content: inner,
      shotBox,
      actions,
      toolCount: toolCalls.length,
      startTs: Date.now(),
    };
  }

  function renderMessage(m, convId = activeConvId, opts = {}) {
    if (m.role === "user") {
      renderUserMessage(m, convId);
    } else if (m.role === "assistant") {
      if (!m.content && !(m.toolCalls && m.toolCalls.length)) return;
      renderAssistantFromHistory(m, convId, opts);
    }
    // preserveScroll（编辑/取消编辑重渲染）不滚底：先保持用户当前视口，再由编辑态按需最小显露编辑卡片
    if (!opts.preserveScroll) scrollToBottom(convId);
  }
  function renderUserMessage(m, convId = activeConvId) {
    createUserMessageView(msgsContentEl(convId), m, {
      editing: getState(convId).editingId === m.id,
      onSave: (textarea) => saveEdit(m, textarea),
      onCancel: () => {
        getState(convId).editingId = null;
        renderMessages(convId, { preserveScroll: true });
      },
      onEdit: () => {
        if (getState(convId).streaming) return;
        getState(convId).editingId = m.id;
        renderMessages(convId);
      },
    });
  }
  function saveEdit(m, ta) {
    if (getState(activeConvId).streaming) return;
    const newText = ta.value.trim();
    if (!newText) return;
    const convId = activeConvId;
    const st = getState(convId);
    st.editingId = null;
    st.scrollPaused = false; // 显式提交新分支：从第一次重渲染开始恢复自动跟随
    const conv = currentConv();
    const idx = conv.messages.findIndex((message) => message.id === m.id);
    if (idx === -1) { renderMessages(); return; }
    conv.messages = conv.messages.slice(0, idx);
    delete conv.contextSummary; // 编辑会改变摘要覆盖区，下一次从完整 transcript 重新建立上下文
    renderMessages(convId);
    // 截断历史并插入新用户消息会继续改变布局；跨过当前任务后，再在下一帧按最终 scrollHeight 贴底。
    setTimeout(() => {
      window.requestAnimationFrame(() => {
        if (convId !== activeConvId) return;
        // 清空/重建列表产生的过期 scroll 事件可能在此之前才派发；显式提交新分支应覆盖它。
        getState(convId).scrollPaused = false;
        scrollToBottom(convId);
      });
    }, 0);
    runAgent(convId, newText);
  }
  function regenerateAssistant(asstMsg) {
    if (getState(activeConvId).streaming) return;
    const conv = currentConv();
    const idx = conv.messages.indexOf(asstMsg);
    if (idx === -1) return;
    let j = -1;
    for (let k = idx - 1; k >= 0; k--) {
      if (conv.messages[k].role === "user") { j = k; break; }
    }
    if (j === -1) return;
    const userText = conv.messages[j].content;
    conv.messages = conv.messages.slice(0, j);
    delete conv.contextSummary; // 重新生成会截断历史，旧摘要边界不再可靠
    renderMessages();
    runAgent(activeConvId, userText);
  }
  // 分支：以该条 assistant 回复为分叉点，继承当前对话到此（含）的记录，新建「{origin}·分支」并切换过去。
  // 语义 = git branch：历史不变、从该回复继续；运行中禁止（避免分支半成品）
  function forkAtAssistant(asstMsg) {
    if (getState(activeConvId).streaming) return;
    const conv = currentConv();
    const idx = conv.messages.indexOf(asstMsg);
    if (idx === -1) return;
    const prefix = conv.messages.slice(0, idx + 1);
    if (!prefix.length) return;
    const originTitle = conv.title || "新对话";
    const newId = uid("c_");
    const now = Date.now();
    convData.conversations[newId] = {
      id: newId,
      title: originTitle + "·分支",
      createdAt: now,
      updatedAt: now,
      messages: prefix.map((m) => ({ ...m })), // 浅拷贝：历史消息为纯数据，流式不会回头改
    };
    saveConversations();
    renderConvList(); // 新分支出现在会话列表
    switchTab(newId); // 切到新分支（完整契约：草稿/滚动/子树显隐/按钮态；懒渲染该分支历史）
    notify(`已分支为新对话「${originTitle}·分支」`, "success");
  }
  // 工具「人话摘要」：从工具名 + 参数推断 Agent 在干什么（弱化工具名、突出动作描述）
  function toolSummary(tc) {
    let args = {};
    try {
      args = JSON.parse(tc.arguments || "{}");
    } catch (e) {}
    switch (tc.name) {
      case "page_snapshot": return "获取页面快照";
      case "get_page_text": return "读取页面正文";
      case "get_element_text": return `读取元素 ${args.idx} 的文本`;
      case "click_element": return `点击元素 ${args.idx}`;
      case "input_text": return `向元素 ${args.idx} 输入文本`;
      case "press_key": return `按下 ${args.key || "按键"}`;
      case "select_option": return `选择下拉项「${String(args.value || "").slice(0, 20)}」`;
      case "hover_element": return `悬停元素 ${args.idx}`;
      case "scroll": return `滚动页面（${args.direction || "down"}）`;
      case "wait": return `等待 ${args.ms || "0"}ms`;
      case "navigate": return `跳转 ${String(args.url || "").slice(0, 40)}`;
      case "go_back": return "返回上一页";
      case "annotate": return `标注「${String(args.text || "").slice(0, 20)}」`;
      case "manage_annotations": return `管理标注（${args.action || ""}）`;
      case "web_search": return `搜索「${String(args.query || "").slice(0, 20)}」`;
      case "web_extract": return `提取正文 ${String(args.url || "").replace(/^https?:\/\//, "").slice(0, 30)}`;
      case "fetch_url": return `抓取 ${String(args.url || "").replace(/^https?:\/\//, "").slice(0, 30)}`;
      case "run_js": return `执行 JS：${codeSummary(args.code)}`;
      case "add_element": return "插入 HTML 元素";
      case "remove_element": return `移除元素 ${args.idx}`;
      case "set_style": return `设置元素 ${args.idx} 样式`;
      case "inject_css": return "注入全局样式";
      case "create_ui": return "创建 UI 组件";
      case "save_skill": return `固化 skill「${args.name || ""}」`;
      case "manage_skills": return `管理 skill（${args.action || ""}）`;
      case "spawn_sub_agent": return "启动子代理调研";
      default: {
        // 自定义工具：优先用其 description 生成人话摘要（兜底裸工具名）
        const ct = customTools.find((x) => x.name === tc.name);
        const d = ct && ct.def && ct.def.function && ct.def.function.description;
        return d ? truncateText(d, 40) : tc.name;
      }
    }
  }
  function codeSummary(code) {
    const s = String(code || "").replace(/\s+/g, " ").trim();
    return s.length > 40 ? s.slice(0, 40) + "…" : s;
  }
  function buildToolBlock(tc) {
    const det = el("details", "pc-tool");
    const sum = el("summary");
    sum.textContent = `🔧 ${tc.name || "tool"}`;
    const args = el("pre", "pc-args");
    args.textContent = tc.arguments || "{}";
    const res = el("pre", "pc-result");
    res.textContent = tc.result || "";
    det.append(sum, args, res);
    return det;
  }
  // 历史消息渲染：执行轨迹（思考 + 工具 timeline，默认折叠为一行摘要）+ 最终内容（独立视觉中心）
  function renderAssistantFromHistory(m, convId = activeConvId, opts = {}) {
    createAssistantMessageView(msgsContentEl(convId), m, {
      onRegenerate: () => regenerateAssistant(m),
      onFork: () => forkAtAssistant(m),
    });
    if (!opts.preserveScroll) scrollToBottom(convId);
  }
  // 执行轨迹根组件：head（状态 + 统计 + 展开钮）+ body（事件列表）。collapsed 时仅显示 head 一行
  function buildTraceRoot(statusText, metaText, collapsed) {
    const trace = el("div", "pc-trace" + (collapsed ? " pc-collapsed" : ""));
    const head = el("div", "pc-trace-head");
    const status = el("span", "pc-trace-status");
    status.textContent = statusText;
    const meta = el("span", "pc-trace-meta");
    meta.textContent = metaText;
    const toggle = el("button", "pc-trace-toggle");
    toggle.textContent = collapsed ? "▸" : "▾";
    toggle.title = "展开/收起执行过程";
    toggle.setAttribute("aria-label", collapsed ? "展开执行过程" : "收起执行过程");
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    head.append(status, meta, toggle);
    const body = el("div", "pc-trace-body");
    trace.append(head, body);
    head.addEventListener("click", () => {
      const isCollapsed = trace.classList.toggle("pc-collapsed");
      toggle.textContent = isCollapsed ? "▸" : "▾";
      toggle.setAttribute("aria-label", isCollapsed ? "展开执行过程" : "收起执行过程");
      toggle.setAttribute("aria-expanded", isCollapsed ? "false" : "true");
    });
    return { trace, head, status, meta, toggle, body };
  }
  // 追加思考事件行：默认只显示一句摘要（90 字），点击展开全文
  function appendThinkStep(body, summary, fullText) {
    const step = el("div", "pc-trace-step pc-trace-think");
    const icon = el("span", "pc-trace-icon");
    icon.textContent = "🧠";
    const sum = el("span", "pc-trace-sum");
    const detail = el("div", "pc-trace-detail");
    step.append(icon, sum, detail);
    body.appendChild(step);
    step.addEventListener("click", () => step.classList.toggle("pc-open"));
    if (summary != null) sum.textContent = firstSentence(summary, 90);
    if (fullText != null) detail.textContent = fullText;
    return { step, sum, detail };
  }
  // 追加工具事件行：工具名小字 + 人话摘要主标题 + 耗时；点击展开 Input/Output
  function appendToolStep(body, tc, resultStr, duration) {
    const step = el("div", "pc-trace-step pc-trace-tool");
    const icon = el("span", "pc-trace-icon");
    icon.textContent = "🔧";
    const name = el("span", "pc-trace-name");
    name.textContent = tc.name || "tool";
    const sum = el("span", "pc-trace-sum");
    sum.textContent = toolSummary(tc);
    const time = el("span", "pc-trace-time");
    time.textContent = duration != null && duration > 0 ? (duration / 1000).toFixed(1) + "s" : "";
    const detail = el("div", "pc-trace-detail");
    const inL = el("div", "pc-trace-label");
    inL.textContent = "Input";
    const inP = el("pre", "pc-trace-code");
    inP.textContent = tc.arguments || "{}";
    const outL = el("div", "pc-trace-label");
    outL.textContent = "Output";
    const outP = el("pre", "pc-trace-code");
    outP.textContent = resultStr || "";
    detail.append(inL, inP, outL, outP);
    step.append(icon, name, sum, time, detail);
    body.appendChild(step);
    step.addEventListener("click", () => step.classList.toggle("pc-open"));
    return step;
  }
  // 当前流式思考事件行（下个工具/收尾时置空，thinking 各自成行）
  // ---- I1.5.3 流式渲染：思考/内容/状态/文件卡片/页面内预览/lightbox ----
  function createAssistantSlot(convId, asstMsg) {
    const st = getState(convId);
    if (st.assistantNode) finalizeAssistant(convId, st.assistantMsg);
    st.assistantNode = createAssistantMessageView(msgsContentEl(convId), asstMsg, {
      streaming: true,
      onRegenerate: () => regenerateAssistant(asstMsg),
      onFork: () => forkAtAssistant(asstMsg),
    });
    st.assistantMsg = asstMsg;
    scrollToBottom(convId);
  }
  function updateAgentThinking(state, text, scroll) {
    const n = state && state.assistantNode;
    if (!n) return;
    if (!state.thinkStep || !state.thinkStep.step.isConnected) {
      state.thinkStep = appendThinkStep(n.traceBody, "", "");
    }
    if (state.thinkStep.sum) state.thinkStep.sum.textContent = firstSentence(text, 90);
    if (state.thinkStep.detail) state.thinkStep.detail.textContent = text;
    if (scroll) scroll();
  }
  function updateThinking(convId, text) {
    updateAgentThinking(getState(convId), text, () => scrollToBottom(convId));
  }
  // content 分片打字机渲染：每 24ms 最多 60 字符，跨宏任务推进。
  // GM_xmlhttpRequest 无法真正流式读取响应体（onprogress 拿不到增量文本，内容常在 onload
  // 一次性交付）；即时渲染会被浏览器合帧成「一次性出现」。分片保证无论底层是否真流式都逐字呈现。
  // tick 闭包持有 st 引用（对象引用稳定，跨 run 安全），定时器存 st.renderTimer——每个会话独立打字机
  function scheduleAgentContentRender(state, text, scroll) {
    state.renderPending = text;
    if (state.renderTimer) return;
    const tick = () => {
      state.renderTimer = null;
      const n = state.assistantNode;
      if (!n) return;
      const next = Math.min(state.renderPending.length, state.renderLen + 60);
      if (next > state.renderLen) {
        state.renderLen = next;
        n.content.style.whiteSpace = "pre-wrap";
        n.content.textContent = state.renderPending.slice(0, state.renderLen);
        if (scroll) scroll();
      }
      if (state.renderLen < state.renderPending.length) state.renderTimer = setTimeout(tick, 24);
    };
    state.renderTimer = setTimeout(tick, 24);
  }
  function flushAgentContentRender(state) {
    if (!state) return;
    if (state.renderTimer) clearTimeout(state.renderTimer);
    state.renderTimer = null;
    state.renderPending = "";
    state.renderLen = 0;
  }
  function updateAgentContent(state, text, scroll) {
    if (!state || !state.assistantNode) return;
    scheduleAgentContentRender(state, text, scroll);
  }
  function updateContent(convId, text) {
    updateAgentContent(getState(convId), text, () => scrollToBottom(convId));
  }
  function setAgentViewStatus(state, text, scroll) {
    const n = state && state.assistantNode;
    if (!n) return;
    // 状态并入执行轨迹头部（终态如「已停止」不带 ◉）
    if (n.traceStatus) n.traceStatus.textContent = text === "已停止" ? "已停止" : "◉ " + text;
    if (scroll) scroll();
  }
  function setStatus(convId, text) {
    setAgentViewStatus(getState(convId), text, () => scrollToBottom(convId));
  }
  // 截图卡片：渲染到助手消息内容下方（对话流中可见），点击放大查看。当轮传 shotDataUrl（大图），
  // 历史重建时无大图（不落盘）→ 用缩略图（仍可点击放大）
  function appendScreenshotCard(node, meta, shotDataUrl) {
    const box = node && node.shotBox;
    if (!box || !meta) return;
    const url = shotDataUrl || meta.thumbUrl;
    if (!url) return;
    const card = el("div", "wa-shot-card");
    const img = el("img");
    img.src = url;
    img.alt = `页面截图 ${meta.width}×${meta.height}（${meta.area}）`;
    img.loading = "lazy";
    img.title = "点击放大";
    img.addEventListener("click", () => openShotLightbox(shotDataUrl || meta.thumbUrl, meta));
    const metaLine = el("div", "wa-shot-meta");
    metaLine.textContent = `截图 ${meta.width}×${meta.height} · ${meta.area}`;
    card.append(img, metaLine);
    box.appendChild(card);
  }
  // 文件下载卡片（对话中生成，点击下载）：content 已随工具结果持久化，历史重建也可下载
  // 页面内预览智能判定：HTML 是否依赖原页面资源/脚本（相对路径媒体、站内路径、fetch/localStorage/脚本）。
  // 命中 → 卡片提供「页面内预览」；纯静态 HTML 维持 iframe 预览。
  function needsInlinePreview(content) {
    const c = String(content || "");
    if (/<script[\s>]/i.test(c)) return true;
    if (/<video[\s>]|<audio[\s>]/i.test(c)) return true;
    // src/poster/href 相对路径（非 # / // / http(s) / data: / blob: / mailto: / 纯空格）
    if (/(?:src|poster|href)=["'](?!#|\/\/|https?:|data:|blob:|mailto:|\s)[^"']*["']/i.test(c)) return true;
    // 站内绝对路径（/xxx，非 //host）
    if (/(?:src|poster|href)=["']\/(?!\/)[^"']*["']/i.test(c)) return true;
    if (/\bfetch\s*\(|\bXMLHttpRequest\b|\blocalStorage\b|\bsessionStorage\b|document\.cookie/i.test(c)) return true;
    return false;
  }
  // 内联脚本执行：new Function 在沙箱（绕过页面 CSP 的 unsafe-eval 限制），注入页面真实全局；
  // 屏蔽 document.write（注入后调用会清空主页面文档 → 改写为追加到当前预览 body）
  function executeInline(code) {
    if (!String(code || "").trim()) return;
    try {
      const W = (typeof unsafeWindow !== "undefined" && unsafeWindow) ? unsafeWindow : window;
      const d = W.document;
      const ow = d.write, owln = d.writeln;
      d.write = d.writeln = (str) => {
        const cur = document.querySelector(".wa-inline-preview .wa-inline-prev-body");
        if (cur) cur.insertAdjacentHTML("beforeend", String(str || ""));
      };
      try {
        new Function("window", "document", "location", "navigator", code).call(W, W, d, W.location, W.navigator);
      } finally {
        d.write = ow;
        d.writeln = owln;
      }
    } catch (e) {
      console.log(`页面内预览脚本错误: ${e.message}`);
      notify(`页面内预览脚本错误: ${e.message}`, "error");
    }
  }
  // 页面内预览：把 HTML 作为完整 document 在原页面上下文还原（全屏 overlay），
  // 相对路径媒体按原页面 baseURI 解析、脚本在页面全局执行、同源 fetch/登录态可用——绕开 iframe 限制。
  // head 资源（link/style/base）克隆生效；脚本按序执行（内联立即、外部 script 节点加载）。
  // 当前页面内预览的关闭回调（单例）：重开时先摘旧 Esc 监听 + 移除旧 overlay，防监听堆积
  let inlinePreviewClose = null; // 单例关闭（openInlinePreview 设置，close/Esc/面板预览条调用）
  function openInlinePreview(filename, content) {
    if (inlinePreviewClose) { inlinePreviewClose(); inlinePreviewClose = null; } // 单例：关掉旧的
    // 预览全屏覆盖原页面：把对话框面板临时提到预览层之上，让面板预览条的「关闭预览」在预览时仍可操作
    const panelEl = document.getElementById("webassist-panel");
    if (panelEl) panelEl.classList.add("pc-above-preview");
    // 面板顶部预览条：显示当前预览文件名 + 关闭入口（预览关闭后隐藏）
    const prevBar = document.getElementById("wa-prev-bar");
    if (prevBar) {
      const nameEl = document.getElementById("wa-prev-bar-name");
      if (nameEl) nameEl.textContent = filename;
      prevBar.hidden = false;
    }
    const ov = el("div", "wa-inline-preview");
    const head = el("div", "wa-inline-prev-head");
    head.innerHTML = `<span>页面内预览 · ${escapeHtml(filename)}</span>`;
    const closeBtn = el("button", "pc-icon-btn");
    closeBtn.title = "关闭预览";
    closeBtn.innerHTML = svgIcon("x");
    // Esc 关闭；关闭时移除按键监听，防重复打开堆积
    const onKey = (e) => { if (e.key === "Escape") close(); };
    const close = () => {
      document.removeEventListener("keydown", onKey);
      inlinePreviewClose = null;
      window.__waClosePreview = null; // 预览关闭：清除给预览内脚本的关闭入口
      ov.remove();
      const panelEl = document.getElementById("webassist-panel");
      if (panelEl) panelEl.classList.remove("pc-above-preview");
      const prevBar = document.getElementById("wa-prev-bar");
      if (prevBar) prevBar.hidden = true;
    };
    closeBtn.addEventListener("click", close);
    document.addEventListener("keydown", onKey);
    inlinePreviewClose = close;
    // 暴露关闭入口给预览内脚本（HTML 内容里的「关闭预览」按钮可调用 window.__waClosePreview()）；
    // 仅预览打开期间存在，关闭即清理。预览本身自带头部 ✕ / Esc / 面板预览条三通道关闭。
    window.__waClosePreview = close;
    head.appendChild(closeBtn);
    const bodyEl = el("div", "wa-inline-prev-body");
    const scopeCls = "wa-prev-" + Date.now().toString(36) + Math.floor(Math.random() * 46656).toString(36); // @scope 唯一容器 class（预览 CSS 只作用于其内）
    bodyEl.classList.add(scopeCls);
    ov.append(head, bodyEl);
    document.body.appendChild(ov);

    const parsed = new DOMParser().parseFromString(content, "text/html");
    const scripts = [];
    // 收集整个文档的 script（head+body 都可能）并从文档移除——script 标签经 innerHTML 注入不会执行
    for (const s of Array.from(parsed.querySelectorAll("script"))) {
      scripts.push({ src: s.getAttribute("src"), code: s.textContent });
      s.remove();
    }
    // head 其余资源（link[rel=stylesheet]/style/base 等）克隆生效
    const headFrag = document.createDocumentFragment();
    for (const n of Array.from(parsed.head ? parsed.head.children : [])) {
      const clone = document.importNode(n, true);
      // 内联 <style> 用 @scope 限定到预览容器：预览 CSS 不再泄漏污染页面（老浏览器忽略 @scope → 回退现行为）。
      // <link rel=stylesheet> 为独立文件无法包裹（跨域 fetch 拿不到文本），保持现状全局生效（生成 HTML 多为内联 style）。
      if (clone.tagName === "STYLE" && clone.textContent) {
        clone.textContent = `@scope (.${scopeCls}) { ${clone.textContent} }`;
      }
      headFrag.appendChild(clone);
    }
    bodyEl.innerHTML = parsed.body ? parsed.body.innerHTML : content; // 相对路径基于原页面 baseURI 解析
    if (headFrag.childNodes.length) bodyEl.prepend(headFrag); // <base>/<style>/<link> 生效
    for (const s of scripts) {
      if (s.src) {
        const sc = document.createElement("script"); // 外部脚本同源加载执行（受页面 CSP 的 script-src 约束）
        sc.src = s.src;
        bodyEl.appendChild(sc);
      } else {
        executeInline(s.code);
      }
    }
  }
  function appendFileCard(node, meta) {
    const box = node && node.shotBox;
    if (!box || !meta || !meta.filename) return;
    const card = el("div", "wa-file-card");
    const name = el("div", "wa-file-name");
    name.textContent = meta.filename;
    name.title = meta.filename;
    const metaLine = el("div", "wa-file-meta");
    metaLine.textContent = formatFileSize(meta.size || String(meta.content || "").length);
    const btn = el("button", "wa-file-dl");
    btn.innerHTML = svgIcon("down") + "<span>下载</span>";
    btn.addEventListener("click", () => downloadFileBlob(meta.filename, meta.content));
    card.append(name, metaLine, btn);
    // 预览按钮按类型分发：.html → iframe 浮层渲染；md/markdown → markdown 渲染；其余文本类 → 等宽纯文本
    //（json 自动缩进）。文本类就地展开在卡片下方（再点收起），内容上限 + 滚动 + 截断提示防撑爆对话
    const isHtml = /\.html?$/i.test(meta.filename);
    const isTextual = /\.(md|markdown|txt|json|csv|js|mjs|cjs|ts|tsx|jsx|css|scss|less|py|sh|bash|zsh|yml|yaml|xml|toml|ini|log|sql|go|rs|java|c|cpp|h|vue|svelte)$/i.test(meta.filename);
    if (isHtml || isTextual) {
      const pv = el("button", "wa-file-prev");
      pv.innerHTML = svgIcon("eye") + "<span>预览</span>";
      if (isHtml) {
        pv.title = "在右下角打开 HTML 渲染预览（可拖动/关闭）";
        pv.addEventListener("click", async () => {
          try {
            const frame = await createHtmlFrame(meta.content || "", { mode: "same-origin", visible: true });
            frame.keepPreview();
            notify("HTML 预览已打开（右下角，可拖动/关闭）", "info");
          } catch (e) {
            notify(`预览失败: ${e.message}`, "error");
          }
        });
      } else {
        pv.title = "就地展开文件内容预览（再点收起）";
        let pane = null;
        pv.addEventListener("click", () => {
          if (pane && pane.isConnected) {
            pane.remove();
            pane = null;
            pv.innerHTML = svgIcon("eye") + "<span>预览</span>";
            return;
          }
          pane = buildTextPreviewPane(meta);
          card.after(pane);
          pv.innerHTML = svgIcon("x") + "<span>收起</span>";
        });
      }
      // 智能「页面内预览」：HTML 依赖原页面资源/脚本时，额外提供原页面上下文预览
      //（绕开 iframe 的 origin/baseURI/CSP 限制：相对路径媒体、脚本执行、登录态可用）
      if (isHtml && needsInlinePreview(meta.content)) {
        const pv2 = el("button", "wa-file-prev");
        pv2.innerHTML = svgIcon("eye") + "<span>页面内预览</span>";
        pv2.title = "在原页面上下文打开（可执行脚本/读登录态/加载相对路径资源，不受 iframe 限制）";
        pv2.addEventListener("click", () => openInlinePreview(meta.filename, meta.content || ""));
        card.append(pv2);
      }
      card.append(pv);
    }
    box.appendChild(card);
  }
  // 文本类文件就地预览：md 渲染 / 其余等宽纯文本（json 自动缩进）。内容上限 20K + 滚动 + 截断提示
  function buildTextPreviewPane(meta) {
    const MAX_PREVIEW = 20000;
    const content = String(meta.content || "");
    const pane = el("div", "wa-file-prev-pane");
    const body = el("div", "wa-file-prev-body");
    if (/\.(md|markdown)$/i.test(meta.filename)) {
      body.className += " pc-content-inner"; // 复用 markdown 排版样式（p/h/list/code 等）
      body.innerHTML = renderMarkdown(content.slice(0, MAX_PREVIEW)); // renderMarkdown 已 escapeHtml 消毒
    } else {
      let text = content.slice(0, MAX_PREVIEW);
      if (/\.json$/i.test(meta.filename)) {
        try {
          text = JSON.stringify(JSON.parse(text), null, 2); // JSON 缩进更可读
        } catch (e) {}
      }
      const pre = el("pre");
      pre.textContent = text; // textContent 纯文本展示（安全）
      body.appendChild(pre);
    }
    pane.appendChild(body);
    if (content.length > MAX_PREVIEW) {
      const more = el("div", "wa-file-prev-more");
      more.textContent = `内容过长，仅预览前 ${MAX_PREVIEW} 字符（共 ${content.length}），完整内容请下载查看。`;
      pane.appendChild(more);
    }
    return pane;
  }
  // 生成 Blob 并触发浏览器下载（文件名 + UTF-8 文本）。
  // 关键：a.click() 后不能立即 remove——部分浏览器（Firefox 等）在 anchor 移出 DOM 后读不到
  // download 属性，会 fallback 到 blob URL 随机名 → 延迟移除 + 延后 revoke
  function downloadFileBlob(filename, content) {
    try {
      // 文件名清洗：去路径分隔符与非法字符（浏览器下载名白名单），避免污染 a.download
      const safeName = String(filename || "file.txt").replace(/[\\/:*?"<>|\u0000-\u001F]/g, "_").trim() || "file.txt";
      const blob = new Blob([String(content || "")], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = safeName;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      // 延迟移除：确保浏览器已读取 a.download 并启动下载；随后 revoke（文件已开始下载，释放 blob）
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 1000);
      notify(`正在下载 ${safeName}`, "info");
    } catch (e) {
      notify(`下载失败: ${e.message}`, "error");
    }
  }
  // 截图放大查看（lightbox）：优先当轮大图，历史轮次降级缩略图。
  // 点击遮罩（图片以外区域）/ Esc 关闭；真模态：打开时接管焦点 + 锁定背景滚动，关闭时焦点移出（不落回输入框）
  function openShotLightbox(url, meta) {
    if (!url) return;
    const ov = el("div", "wa-shot-lb");
    ov.tabIndex = -1; // 可聚焦（焦点接管目标）
    const img = el("img");
    img.src = url;
    img.alt = "截图放大";
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden"; // 锁定背景滚动（模态）
    const close = () => {
      document.body.style.overflow = prevOverflow;
      ov.remove();
      document.removeEventListener("keydown", onKey, true);
      // 焦点移出 lightbox 并丢回 body（避免落回 web agent 输入框导致误输入）
      const a = document.activeElement;
      if (a && (a === ov || ov.contains(a))) a.blur();
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation(); // 截获 Esc（capture 阶段），避免同时触发面板最小化等
        close();
      }
    };
    ov.addEventListener("click", (e) => {
      if (e.target === ov) {
        // 点击遮罩（图片以外区域）：stopPropagation 防止冒泡到 document 委托造成穿透
        e.stopPropagation();
        close();
      }
    });
    document.addEventListener("keydown", onKey, true);
    ov.appendChild(img);
    document.body.appendChild(ov);
    ov.focus({ preventScroll: true }); // 焦点移入模态（若输入框此前聚焦会被拉走）
  }
  // ---- I1.5.4 工具调用渲染 / 消息折叠 / 附件缩略条 ----
  function renderAgentToolCall(state, tc, resultStr, duration, shotDataUrl, scroll) {
    const n = state && state.assistantNode;
    if (!n) return false;
    state.thinkStep = null; // 新工具后 thinking 重新成行
    // 截图工具：轨迹里显示友好元数据（不刷 base64），图片卡片渲染到消息内容下方（可点击放大）
    let displayStr = resultStr;
    let shotMeta = null;
    let fileMeta = null;
    if (tc.name === "take_screenshot") {
      try {
        const meta = JSON.parse(resultStr);
        if (meta && meta.__screenshot) {
          shotMeta = meta;
          displayStr = `页面截图 ${meta.width}×${meta.height} · ${meta.area}`;
          if (meta.__visionText != null) {
            const brief = String(meta.__visionText).replace(/\s+/g, " ").trim().slice(0, 150);
            if (brief) displayStr += `\n视觉解读：${brief}${brief.length >= 150 ? "…" : ""}`;
          }
        }
      } catch (e) {}
    }
    // create_file：生成文件 → 下载卡片（对话中可点击下载）
    if (tc.name === "create_file") {
      try {
        const meta = JSON.parse(resultStr);
        if (meta && meta.__file && meta.ok) {
          fileMeta = meta;
          displayStr = `生成文件 ${meta.filename}（${formatFileSize(meta.size || String(meta.content || "").length)}）`;
        }
      } catch (e) {}
    }
    appendToolStep(n.traceBody, tc, displayStr, duration);
    if (shotMeta) appendScreenshotCard(n, shotMeta, shotDataUrl);
    if (fileMeta) appendFileCard(n, fileMeta);
    n.toolCount++;
    const t = (Date.now() - n.startTs) / 1000;
    n.traceMeta.textContent = `${n.toolCount} tools · ${t.toFixed(1)}s`;
    if (scroll) scroll();
    return !!(shotMeta || fileMeta);
  }
  function renderToolCall(convId, tc, resultStr, duration, shotDataUrl) {
    const hasArtifact = renderAgentToolCall(
      getState(convId),
      tc,
      resultStr,
      duration,
      shotDataUrl,
      () => scrollToBottom(convId)
    );
    if (hasArtifact) refreshAttachStrip(convId);
  }
  function finalizeAgentAssistant(state, asstMsg, scroll) {
    const n = state && state.assistantNode;
    if (!n || n.wrap.dataset.pcFinalized) return;
    n.wrap.dataset.pcFinalized = "1";
    flushAgentContentRender(state);
    state.thinkStep = null;
    asstMsg = asstMsg || { reasoning: "", content: "", toolCalls: [] };
    // 执行轨迹收尾：有过程步骤（思考/工具）才折叠为「✓ 完成」摘要；纯内容问答无过程，直接隐藏轨迹
    if (n.traceBody.childElementCount > 0) {
      const t = (Date.now() - n.startTs) / 1000;
      n.traceStatus.textContent = "✓ 完成";
      n.traceMeta.textContent = `${n.toolCount} tools · ${t.toFixed(1)}s`;
      n.trace.classList.add("pc-collapsed");
      const toggle = n.trace.querySelector(".pc-trace-toggle");
      if (toggle) toggle.textContent = "▸";
    } else {
      n.trace.style.display = "none";
    }
    // 最终内容：markdown 渲染 + 折叠
    if (asstMsg.content) {
      n.content.style.whiteSpace = "";
      n.content.innerHTML = renderMarkdown(asstMsg.content);
      makeCollapsible(n.content);
    } else {
      n.content.closest(".pc-content").style.display = "none";
    }
    if (scroll) {
      scroll();
      settleAgentScroll(state, scroll);
    }
  }
  function finalizeAssistant(convId, asstMsg) {
    finalizeAgentAssistant(getState(convId), asstMsg, () => scrollToBottom(convId));
    refreshAttachStrip(convId); // 直播消息完成：截图/文件落地后更新缩略条
  }
  function renderMessages(convId = activeConvId, options = {}) {
    const list = msgsContentEl(convId);
    if (!list) return;
    const editing = !!getState(convId).editingId;
    const preserveScroll = editing || !!options.preserveScroll;
    const scroller = messagesEl();
    const previousScrollTop = preserveScroll && scroller ? scroller.scrollTop : null;
    const restoreScroll = () => {
      if (previousScrollTop != null && scroller) scroller.scrollTop = previousScrollTop;
    };
    // 清空消息内容（回到底部按钮在滚动容器 messages 层，不受影响）
    list.innerHTML = "";
    const conv = convData.conversations[convId];
    if (conv) for (const m of conv.messages) renderMessage(m, convId, { preserveScroll });
    if (editing) {
      // 编辑态先恢复用户点击时的视口；focus 禁止浏览器滚动，再只在消息区内最小调整使编辑卡片完整可见。
      restoreScroll();
      requestAnimationFrame(() => {
        const ta = list.querySelector(".pc-edit-input");
        if (ta) {
          restoreScroll();
          focusEditorWithinMessages(ta, scroller, () => !!getState(convId).editingId);
        }
      });
    } else if (preserveScroll) {
      restoreScroll();
    } else {
      scrollToBottom(convId);
    }
    refreshAttachStrip(convId); // 渲染后按当前会话重建缩略条（启动/开关面板/编辑/重生成/压缩）
  }

  // ---------- 附件缩略条 ----------
  function attachStripEl() {
    return document.getElementById("wa-attach-strip");
  }
  // 从消息模型派生附件清单：截图（__screenshot + thumbUrl）与生成文件（__file + filename）
  // 附件无独立字段，藏在 assistant.toolCalls[].result 的 JSON 字符串里（与 renderAssistantFromHistory 重放同源）
  function collectSessionAttachments(convId) {
    const conv = convData.conversations[convId];
    const out = [];
    if (!conv) return out;
    for (const m of conv.messages) {
      if (!(m.toolCalls && m.toolCalls.length)) continue;
      for (const tc of m.toolCalls) {
        if (typeof tc.result !== "string" || !tc.result) continue;
        let meta;
        try {
          meta = JSON.parse(tc.result);
        } catch (e) {
          continue;
        }
        if (!meta) continue;
        if (tc.name === "take_screenshot" && meta.__screenshot && meta.thumbUrl) {
          out.push({ type: "shot", mid: m.id, thumbUrl: meta.thumbUrl, meta });
        } else if (tc.name === "create_file" && meta.__file && meta.ok && meta.filename) {
          out.push({ type: "file", mid: m.id, filename: meta.filename, meta });
        }
      }
    }
    return out;
  }
  // 重建缩略条：仅前台会话；无附件 → 隐藏（display:none，零占高）。幂等，可被多处钩子重复调用
  function refreshAttachStrip(convId = activeConvId) {
    if (convId !== activeConvId) return; // 后台并行会话不碰前台条
    const strip = attachStripEl();
    if (!strip) return;
    const items = collectSessionAttachments(convId);
    strip.innerHTML = "";
    if (!items.length) {
      strip.classList.remove("show");
      return;
    }
    strip.classList.add("show");
    for (const it of items) {
      const chip = el("button", it.type === "shot" ? "wa-attach-chip wa-attach-shot" : "wa-attach-chip wa-attach-file");
      chip.type = "button";
      chip.title =
        it.type === "shot"
          ? `页面截图 ${it.meta.width}×${it.meta.height} · ${it.meta.area}（点击定位）`
          : it.filename;
      chip.addEventListener("click", () => locateAndFlash(it.mid));
      if (it.type === "shot") {
        const img = el("img");
        img.src = it.thumbUrl;
        img.alt = "截图缩略图";
        img.loading = "lazy";
        chip.appendChild(img);
      } else {
        const ico = el("span", "wa-attach-file-ico");
        ico.innerHTML =
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';
        const name = el("span", "wa-attach-name");
        name.textContent = it.filename;
        chip.append(ico, name);
      }
      strip.appendChild(chip);
    }
  }
  let attachFlashTimer = null;
  // 点击缩略条 → 滚动定位到对应消息（data-mid 锚点）+ 短暂脉冲高亮；消息已删/被压缩 → 静默 no-op
  function locateAndFlash(mid, convId = activeConvId) {
    const session = msgsContentEl(convId);
    if (!session) return;
    let node = session.querySelector('.pc-msg[data-mid="' + mid + '"]');
    // 缩略条能显示说明消息在模型里；若 DOM 未渲染/被清（软导航重挂、重渲染竞态等）→ 非流式时全量重渲染后重试
    if (!node && !getState(convId).streaming) {
      renderMessages(convId);
      node = session.querySelector('.pc-msg[data-mid="' + mid + '"]');
    }
    if (!node) return;
    node.scrollIntoView({ behavior: "smooth", block: "center" });
    node.classList.add("pc-msg-flash");
    if (attachFlashTimer) clearTimeout(attachFlashTimer);
    attachFlashTimer = setTimeout(() => {
      for (const n of session.querySelectorAll(".pc-msg-flash")) n.classList.remove("pc-msg-flash");
    }, 1700);
  }

  // 设置弹窗（含自定义工具 textarea + run_js 开关）
  // ---- I1.5.5 设置弹窗：概览/打开/连接测试/表单读写 ----
  function refreshSettingsOverview() {
    const setState = (itemId, valueId, ready, readyText, idleText) => {
      const item = document.getElementById(itemId);
      const value = document.getElementById(valueId);
      if (item) item.classList.toggle("pc-good", ready);
      if (value) value.textContent = ready ? readyText : idleText;
    };
    const modelReady = !!(chatSettings.apiBase && chatSettings.apiKey && chatSettings.model);
    const serverReady = !!(serverStatus && serverStatus.connected);
    const driveReady = !!getDriveToken();
    setState("pc-overview-model", "pc-overview-model-value", modelReady, "已配置", "未配置");
    setState("pc-overview-server", "pc-overview-server-value", serverReady, "已连接", chatSettings.serverUrl ? "未连接" : "未配置");
    setState("pc-overview-drive", "pc-overview-drive-value", driveReady, "已连接", "未连接");
    const modelSectionState = document.getElementById("pc-model-section-state");
    if (modelSectionState) {
      modelSectionState.textContent = modelReady ? "已配置" : "未配置";
      modelSectionState.classList.toggle("pc-good", modelReady);
    }
  }
  function fillSettingsForm(opts = {}) {
    const preserveFocused = !!opts.preserveFocused;
    const previousSettings = opts.previousSettings || chatSettings;
    const active = preserveFocused ? document.activeElement : null;
    let preservedDraft = false;
    const setField = (id, value, prop = "value", previousValue = value) => {
      const field = document.getElementById(id);
      if (!field) return;
      const displayedPreviousValue = prop === "checked" ? !!previousValue : String(previousValue ?? "");
      if (field === active && !Object.is(field[prop], displayedPreviousValue)) {
        preservedDraft = true;
        return;
      }
      field[prop] = value;
    };
    setField("pc-api-base", chatSettings.apiBase || "", "value", previousSettings.apiBase || "");
    setField("pc-api-key", chatSettings.apiKey || "", "value", previousSettings.apiKey || "");
    setField("pc-model", chatSettings.model || "", "value", previousSettings.model || "");
    setField("pc-xlate-model", chatSettings.xlateModel || "", "value", previousSettings.xlateModel || "");
    setField("pc-vision-model", chatSettings.visionModel || "", "value", previousSettings.visionModel || "");
    setField("pc-server-url", chatSettings.serverUrl || "", "value", previousSettings.serverUrl || "");
    setField("pc-drive-auto", !!chatSettings.driveAutoBackup, "checked", !!previousSettings.driveAutoBackup);
    setField("pc-global-tools", chatSettings.globalToolsRaw || "", "value", previousSettings.globalToolsRaw || "");
    setField("pc-site-tools", chatSettings.siteToolsRaw || "", "value", previousSettings.siteToolsRaw || "");
    setField("pc-memory", chatSettings.memoryRaw || "", "value", previousSettings.memoryRaw || "");
    setField("pc-memory-site", chatSettings.siteMemoryRaw || "", "value", previousSettings.siteMemoryRaw || "");
    setField("pc-run-js", !!chatSettings.runJsEnabled, "checked", !!previousSettings.runJsEnabled);
    setField("pc-dom-tools", chatSettings.domToolsEnabled !== false, "checked", previousSettings.domToolsEnabled !== false);
    setField("pc-context-window", chatSettings.contextWindow || DEFAULT_CONTEXT_WINDOW, "value", previousSettings.contextWindow || DEFAULT_CONTEXT_WINDOW);
    setField("pc-usage-stats", !!chatSettings.showUsageStats, "checked", !!previousSettings.showUsageStats);
    setField("pc-max-turns", chatSettings.maxTurns || 500, "value", previousSettings.maxTurns || 500);
    setField("pc-shortcut-key", chatSettings.shortcutKey || "a", "value", previousSettings.shortcutKey || "a");
    setField("pc-sel-translate-key", chatSettings.selTranslateKey || "alt+t", "value", previousSettings.selTranslateKey || "alt+t");
    setField("pc-sel-highlight-key", chatSettings.selHighlightKey || "alt+y", "value", previousSettings.selHighlightKey || "alt+y");
    setField("pc-sel-note-key", chatSettings.selNoteKey || "alt+n", "value", previousSettings.selNoteKey || "alt+n");
    setField("pc-host-selection", hostTakesSelection(), "checked", hostTakesSelection());
    setField("pc-hl-engine", chatSettings.hlEngine === "highlight" ? "highlight" : "mark", "value", previousSettings.hlEngine === "highlight" ? "highlight" : "mark");
    setField("pc-hl-color", WA_HL_ORDER.includes(chatSettings.hlColor) ? chatSettings.hlColor : "yellow", "value", WA_HL_ORDER.includes(previousSettings.hlColor) ? previousSettings.hlColor : "yellow");
    setField("pc-note-color", WA_HL_ORDER.includes(chatSettings.noteColor) ? chatSettings.noteColor : "blue", "value", WA_HL_ORDER.includes(previousSettings.noteColor) ? previousSettings.noteColor : "blue");
    setField("pc-custom-prompt", chatSettings.customSystemPrompt || "", "value", previousSettings.customSystemPrompt || "");
    setField("pc-custom-prompt-site", chatSettings.siteCustomSystemPrompt || "", "value", previousSettings.siteCustomSystemPrompt || "");
    return preservedDraft;
  }
  function openSettings() {
    const modal = document.getElementById("pc-settings");
    if (!modal) return;
    fillSettingsForm();
    refreshServerStatusLine(); // 连接状态行（probeServerHealth 结果 / 未配置提示）
    refreshDriveStatusLine();
    const st = document.getElementById("pc-settings-status");
    st.textContent = "";
    st.className = "pc-settings-status";
    refreshSettingsOverview();
    prepOverlayOpen(modal);
    modal.classList.add("pc-open");
  }
  function closeSettings() {
    const modal = document.getElementById("pc-settings");
    if (modal) animateOverlayClose(modal);
  }
  async function testConnection() {
    const base = document.getElementById("pc-api-base").value.trim();
    const key = document.getElementById("pc-api-key").value.trim();
    const model = document.getElementById("pc-model").value.trim();
    const statusEl = document.getElementById("pc-settings-status");
    statusEl.className = "pc-settings-status";
    if (!base || !key || !model) {
      statusEl.textContent = "请填写完整 apiBase / apiKey / model";
      statusEl.classList.add("pc-err");
      return;
    }
    statusEl.textContent = "测试中…";
    try {
      const url = (base.endsWith("/") ? base.slice(0, -1) : base) + "/chat/completions";
      // 走 gmFetch（GM_xmlhttpRequest）：绕过页面 CSP 对 connect-src 的限制
      const res = await gmFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], max_tokens: 1, stream: false }),
      });
      if (res.ok) {
        statusEl.textContent = "✅ 连接成功，配置已自动保存";
        statusEl.classList.add("pc-ok");
        saveSettings({ apiBase: base, apiKey: key, model });
      } else {
        let t = "";
        try {
          t = await res.text();
        } catch (e) {}
        const msg = `HTTP ${res.status} ${t.slice(0, 200)}`;
        statusEl.textContent = `❌ ${msg}`;
        statusEl.classList.add("pc-err");
        notify(`连接失败：${msg}`, "error");
      }
    } catch (e) {
      statusEl.textContent = `❌ 连接失败：${e.message}`;
      statusEl.classList.add("pc-err");
      notify(`连接失败：${e.message}`, "error");
    }
  }
  // 读取设置表单全部字段
  function readSettingsForm() {
    return {
      apiBase: document.getElementById("pc-api-base").value.trim(),
      apiKey: document.getElementById("pc-api-key").value.trim(),
      model: document.getElementById("pc-model").value.trim(),
      xlateModel: document.getElementById("pc-xlate-model").value.trim(),
      visionModel: document.getElementById("pc-vision-model").value.trim(),
      serverUrl: document.getElementById("pc-server-url").value.trim(),
      driveAutoBackup: document.getElementById("pc-drive-auto").checked,
      globalToolsRaw: document.getElementById("pc-global-tools").value,
      siteToolsRaw: document.getElementById("pc-site-tools").value,
      memoryRaw: document.getElementById("pc-memory").value,
      siteMemoryRaw: document.getElementById("pc-memory-site").value,
      runJsEnabled: document.getElementById("pc-run-js").checked,
      domToolsEnabled: document.getElementById("pc-dom-tools").checked,
      showUsageStats: document.getElementById("pc-usage-stats").checked,
      maxTurns: Math.max(1, parseInt(document.getElementById("pc-max-turns").value, 10) || 500),
      // 0 或留空 = 默认 100 万（web agent 配置，按实际模型改）；>0 时 clamp 到 ≥16384（最小有效窗口）
      contextWindow: ((v) => (v > 0 ? Math.max(16384, v) : DEFAULT_CONTEXT_WINDOW))(parseInt(document.getElementById("pc-context-window").value, 10) || 0),
      shortcutKey: document.getElementById("pc-shortcut-key").value.trim() || "a",
      selTranslateKey: document.getElementById("pc-sel-translate-key").value.trim() || "alt+t",
      selHighlightKey: document.getElementById("pc-sel-highlight-key").value.trim() || "alt+y",
      selNoteKey: document.getElementById("pc-sel-note-key").value.trim() || "alt+n",
      hostTakesSelection: document.getElementById("pc-host-selection").checked,
      hlColor: WA_HL_ORDER.includes(document.getElementById("pc-hl-color").value) ? document.getElementById("pc-hl-color").value : "yellow",
      hlEngine: document.getElementById("pc-hl-engine").value === "highlight" ? "highlight" : "mark",
      noteColor: WA_HL_ORDER.includes(document.getElementById("pc-note-color").value) ? document.getElementById("pc-note-color").value : "blue",
      customSystemPrompt: document.getElementById("pc-custom-prompt").value,
      siteCustomSystemPrompt: document.getElementById("pc-custom-prompt-site").value,
    };
  }
  function isValidJsonArray(str) {
    try {
      return Array.isArray(JSON.parse(String(str)));
    } catch (e) {
      return false;
    }
  }
  // 应用设置表单（保存按钮 / 编辑即保存共用）：
  // silent=true 编辑即保存：快捷键非法、tools JSON 非法（编辑中间态）时跳过该字段静默保留旧值，其余正常保存；
  // silent=false 保存按钮：快捷键非法明确提示中断，tools 交由 compileCustomTools 校验。
  function applySettingsFromForm(opts = {}) {
    const prevEngine = chatSettings.hlEngine;
    const prevServerUrl = chatSettings.serverUrl;
    const s = readSettingsForm();
    if (!parseShortcut(s.shortcutKey)) {
      if (opts.silent) {
        delete s.shortcutKey; // 编辑中间态非法：保留旧快捷键
      } else {
        const statusEl = document.getElementById("pc-settings-status");
        statusEl.textContent = "❌ 快捷键格式无效（支持 a / ctrl+shift+a / alt+space 等）";
        statusEl.classList.add("pc-err");
        notify("快捷键格式无效", "error");
        return false;
      }
    }
    if (opts.silent) {
      // tools 编辑中间态 JSON 未闭合：跳过保存（不覆盖旧配置、不刷错误提示），合法后下次自动保存生效
      for (const k of ["globalToolsRaw", "siteToolsRaw"]) {
        if (s[k] && String(s[k]).trim() && !isValidJsonArray(s[k])) delete s[k];
      }
    }
    const patch = {};
    for (const [key, value] of Object.entries(s)) {
      if (key !== "hostTakesSelection" && !Object.is(chatSettings[key], value)) patch[key] = value;
    }
    saveSettings(patch);
    updateStatsBar(); // 用量开关/最大轮次变更立即刷新总览条
    // 宿主让位开关按域名存（非全局 GM 字段）
    try {
      localStorage.setItem(LS_HOST_SELECTION, s.hostTakesSelection ? "1" : "0");
    } catch (e) {}
    ensurePageHelpers();
    compileCustomTools(); // 双作用域独立校验，坏作用域内 notify，不影响另一个
    updateToolsBadge(); // 同步 FAB 工具徽标
    // server 地址变化：重新探测 health（注入/移除 server 工具）
    if (normalizeServerUrl(chatSettings.serverUrl) !== normalizeServerUrl(prevServerUrl)) {
      serverStatus = null; // 旧连接立即失效（工具随之拔出）
      probeServerHealth();
      refreshServerStatusLine();
    }
    // 高亮引擎切换后：清掉旧引擎渲染，按新引擎重建本页标注（mark 包裹 / CSS Highlight 互转）
    if (s.hlEngine !== prevEngine) {
      clearAllHighlightVisual();
      renderAnnotations();
    }
    return true;
  }
  function applySettingsLive() {
    const ok = applySettingsFromForm({ silent: true });
    if (ok) refreshSettingsOverview();
  }
  // ---- I1.5.6 会话操作：新建/发送/转向/停止/工具徽标 ----
  function newConversation() {
    // 并行特性：会话运行中可开新会话（后台会话继续跑）
    setActiveConv(uid("c_"));
    convData.conversations[convData.currentId] = {
      id: convData.currentId,
      title: "新对话",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
    };
    pruneConversations();
    saveConversations();
    // 新会话清输入框与草稿，避免旧会话文本串入
    const inputEl = document.getElementById("pc-input");
    if (inputEl) {
      inputEl.value = "";
      autoResize(inputEl);
    }
    getState(activeConvId).draft = "";
    const titleEl = document.getElementById("pc-title");
    if (titleEl) titleEl.textContent = "新对话";
    showSessionSubtree(activeConvId);
    renderMessages();
    renderConvList(); // 列表打开时新建会话即时出现（关闭状态渲染无害）
    updateSendBtn(); // 新会话未在运行：发送按钮恢复「发送」（旧会话 streaming 时不残留「停止」）
  }
  function autoResize(t) {
    t.style.height = "auto";
    t.style.height = Math.min(t.scrollHeight, 120) + "px";
  }
  function bindAgentComposer(options) {
    const input = options && options.input;
    if (!input) return null;
    const maxHeight = Math.max(40, Number(options.maxHeight) || 120);
    const resize = () => {
      input.style.height = "auto";
      input.style.height = Math.min(input.scrollHeight, maxHeight) + "px";
      if (options.onInput) options.onInput(input.value);
    };
    const onKeydown = (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      if (!event.shiftKey || event.ctrlKey || event.metaKey) {
        event.preventDefault();
        if (options.onSubmit) options.onSubmit();
      }
    };
    input.addEventListener("keydown", onKeydown);
    input.addEventListener("input", resize);
    return {
      resize,
      destroy() {
        input.removeEventListener("keydown", onKeydown);
        input.removeEventListener("input", resize);
      },
    };
  }
  function sendMessage() {
    const input = document.getElementById("pc-input");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    autoResize(input);
    getState(activeConvId).draft = ""; // 发送即清本会话草稿
    updateSendBtn();
    if (getState(activeConvId).streaming) sendSteer(activeConvId, text); // 运行中：转向注入当前任务
    else runAgent(activeConvId, text); // 空闲：新对话轮
  }
  // 运行中用户发消息：持久化为 steer 用户消息（steer:true 标记 + 「转向」tag），
  // 注入到当前 run 的下一轮 LLM 请求；终轮/停止未消费时由 drainUnconsumedSteers 兜底开新 run。
  // 不再排队（原 st.queue 已删）：模型在下一轮综合该消息调整方向，而不是等当前 run 结束。
  function sendAgentSteer(conversation, st, text, persist, render) {
    if (!conversation || !st) return null;
    const userMsg = { id: uid("m_"), role: "user", content: text, steer: true, ts: Date.now() };
    conversation.messages.push(userMsg);
    conversation.updatedAt = Date.now();
    if (render) render(userMsg);
    st.steerPending.push({ id: userMsg.id, text });
    if (persist) persist();
    return userMsg;
  }
  function sendSteer(convId, text) {
    const userMsg = sendAgentSteer(
      convData.conversations[convId],
      getState(convId),
      text,
      saveConversations,
      (message) => renderMessage(message, convId)
    );
    if (!userMsg) return;
    appendSystem("🔄 已发送转向指令，将在当前步骤完成后处理。", convId);
  }
  // 下一轮 LLM 调用边界排空 steer：包装成 <system-reminder> 的 user 消息追加到 tool 结果之后（合法 API 序列），
  // 注入一次即清除，绝不作为后续独立 user turn 重复出现（与 claude-code 的 queued_command 一致）
  function injectPendingSteers(convId, st, apiMessages) {
    if (!st.steerPending || !st.steerPending.length) return;
    for (const s of st.steerPending) {
      apiMessages.push({
        role: "user",
        content: `<system-reminder>用户在你工作时发送了一条新消息，请据此调整当前任务方向，并在当前任务完成后回应它：\n「${s.text}」\n\n重要：你必须处理上述用户消息，不要忽略。</system-reminder>`,
      });
    }
    st.steerPending.length = 0;
  }
  // 终轮/停止时未消费的 steer：以已持久化的 user 消息为触发开新一轮（复用对象，不重复 push/渲染）
  // 返回 runAgent 的 promise，便于调用方 await 等待完成（finally 调用时 fire-and-forget，不影响）
  function drainUnconsumedSteers(convId) {
    const st = getState(convId);
    if (st.streaming || !(st.steerPending && st.steerPending.length)) return;
    const conv = convData.conversations[convId];
    const pending = st.steerPending.splice(0);
    const first = conv && pending.find((item) => conv.messages.some((message) => message.id === item.id));
    const userMsg = first && conv ? conv.messages.find((m) => m.id === first.id) : null;
    if (userMsg) return runAgent(convId, first.text, { userMsg });
  }
  function stopRun(convId = activeConvId) {
    const st = getState(convId);
    if (st.controller) st.controller.abort();
    refreshConvBadge(convId);
  }
  function updateSendBtn() {
    const b = document.getElementById("pc-send");
    const input = document.getElementById("pc-input");
    if (!b) return;
    const st = getState(activeConvId);
    const hasText = input && input.value.trim().length > 0;
    if (st.streaming) {
      b.textContent = hasText ? "转向 ⏎" : "停止";
      b.classList.toggle("pc-stop", !hasText);
    } else {
      b.textContent = "发送";
      b.classList.remove("pc-stop");
    }
  }
  // 自定义工具管理（FAB 右上角徽标触发：查看列表 / 配置 JSON 两视图）
  function updateToolsBadge() {
    const badge = document.getElementById("wa-tools-badge");
    if (!badge) return;
    const hasCustom = customTools.some((t) => t.source !== "site-injected");
    badge.classList.toggle("wa-badge-show", hasCustom);
  }
  // ---- I1.5.7 自定义工具管理弹窗：查看/配置 JSON ----
  function openToolsDialog(view = "view") {
    const ov = document.getElementById("wa-tools-dialog");
    if (!ov) return;
    prepOverlayOpen(ov);
    switchToolsView(view);
    ov.classList.add("pc-open");
  }
  function closeToolsDialog() {
    const ov = document.getElementById("wa-tools-dialog");
    if (!ov) return;
    // 配置草稿（非法 JSON 中间态）退出即丢：dirty 时先确认。防丢是刚性保护，不提供「不再提醒」
    if (toolsCfgDirty.g || toolsCfgDirty.s) {
      const scope = toolsCfgDirty.g ? "全局" : "本站";
      openConfirm(`「${scope}工具」有未保存的配置（JSON 未闭合），关闭后将丢失。确定关闭？`, () => {
        toolsCfgDirty = {};
        animateOverlayClose(ov);
      }, "丢弃并关闭");
      return;
    }
    animateOverlayClose(ov);
  }
  function switchToolsView(view) {
    const ov = document.getElementById("wa-tools-dialog");
    if (!ov) return;
    const isView = view !== "config";
    const viewPane = ov.querySelector("#wa-tools-view");
    const cfgPane = ov.querySelector("#wa-tools-config");
    const btnView = ov.querySelector("#wa-tools-tab-view");
    const btnCfg = ov.querySelector("#wa-tools-tab-config");
    if (viewPane) viewPane.style.display = isView ? "flex" : "none";
    if (cfgPane) cfgPane.style.display = isView ? "none" : "flex";
    if (btnView) btnView.classList.toggle("pc-active", isView);
    if (btnCfg) btnCfg.classList.toggle("pc-active", !isView);
    if (isView) renderToolsList();
    else fillToolsConfig();
  }
  // 查看视图：列出全局 + 本站自定义工具（name / description / scope）
  function renderToolsList() {
    const list = document.getElementById("wa-tools-list");
    if (!list) return;
    list.innerHTML = "";
    const all = [];
    for (const [scope, raw] of [
      ["global", chatSettings.globalToolsRaw],
      ["site", chatSettings.siteToolsRaw],
    ]) {
      for (const t of parseRawArray(raw)) all.push({ name: t.name, description: t.description, scope });
    }
    if (!all.length) {
      const empty = el("div", "wa-tools-empty");
      empty.textContent = "暂无自定义工具。可到「配置」添加 JSON，或在对话中让 Agent 用 save_skill 固化。";
      list.appendChild(empty);
      return;
    }
    for (const t of all) {
      const item = el("div", "wa-tools-item");
      const name = el("span", "wa-tools-item-name");
      name.textContent = t.name;
      const tag = el("span", "wa-tools-item-scope" + (t.scope === "global" ? " wa-scope-global" : ""));
      tag.textContent = t.scope === "global" ? "全局" : "本站";
      const desc = el("span", "wa-tools-item-desc");
      desc.textContent = t.description || "";
      item.append(name, tag, desc);
      list.appendChild(item);
    }
  }
  // 配置视图：填充全局/本站 JSON；仅真实编辑过的未保存草稿需要保留，单纯聚焦不阻挡远端更新
  let toolsCfgDirty = {};
  function fillToolsConfig() {
    const g = document.getElementById("wa-tools-global");
    const s = document.getElementById("wa-tools-site");
    if (g && !toolsCfgDirty.g) g.value = chatSettings.globalToolsRaw || "";
    if (s && !toolsCfgDirty.s) s.value = chatSettings.siteToolsRaw || "";
  }
  // 配置视图编辑即保存：debounce 写回 + 重编译（JSON 编辑中间态跳过，合法后自动生效）
  function bindToolsConfig() {
    const g = document.getElementById("wa-tools-global");
    const s = document.getElementById("wa-tools-site");
    const save = (key, ta, k) => {
      const persist = debounce(() => {
        const val = ta.value;
        if (val.trim() && !isValidJsonArray(val)) {
          toolsCfgDirty[k] = true; // 非法中间态：保留草稿，切 tab 不覆盖
          return;
        }
        toolsCfgDirty[k] = false;
        chatSettings[key] = val;
        saveSettings({ [key]: val });
        compileCustomTools();
        updateToolsBadge();
      }, 500);
      ta.addEventListener("input", () => {
        toolsCfgDirty[k] = true;
        persist();
      });
      ta.addEventListener("blur", () => persist.flush());
    };
    if (g) save("globalToolsRaw", g, "g");
    if (s) save("siteToolsRaw", s, "s");
  }
  // FAB 忙碌标识：任一会话运行中显示转圈（面板最小化后仍可见，全部会话结束自动消失；计数化支持并行）
  function setFabLoading() {
    const fab = document.getElementById("webassist-fab");
    let running = 0;
    for (const st of convStates.values()) if (st.streaming) running++;
    if (isInlineAgentStreaming()) running++; // inline 对话运行中同样转（与主 agent 一致）
    if (fab) fab.classList.toggle("pc-fab-busy", running > 0);
    syncTabStatus(); // 后台标签状态跟随主对话与 inline 的运行状态
  }
  // ---- I1.5.8 mountChat：面板/FAB/各弹窗 DOM 装配 ----
  function mountChat() {
    if (document.getElementById("webassist-root")) return false;
    if (!injectStyle()) {
      // 页面 CSP 禁止样式（style-src 'none'，如部分资源/错误页）：不挂载 UI，避免无样式错乱界面
      console.warn("[web-assist] 页面 CSP 禁止样式注入（style-src 'none'），已跳过 UI 挂载。");
      return false;
    }
    ensurePageHelpers();
    const root = el("div");
    root.id = "webassist-root";
    const fab = el("button", "");
    fab.id = "webassist-fab";
    fab.title = "Web 助手";
    fab.innerHTML =
      '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>';
    fab.appendChild(el("div", "pc-fab-spinner")); // 请求进行中的忙碌标识（见 setFabLoading）
    const badge = el("span", "wa-tools-badge");
    badge.id = "wa-tools-badge";
    badge.title = "自定义工具";
    badge.innerHTML = svgIcon("settings");
    badge.addEventListener("click", (e) => {
      e.stopPropagation(); // 不触发 FAB 面板开关
      openToolsDialog("view");
    });
    fab.appendChild(badge);
    fab.addEventListener("click", () => {
      // 拖动结束 500ms 内的 click 是拖动残留（浏览器为 mousedown+mouseup 派发的 click），忽略
      if (Date.now() - lastFabDragEnd < 500) return;
      togglePanel();
    });
    const panel = el("div");
    panel.id = "webassist-panel";
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "Web Agent");
    const header = el("div", "pc-header");
    // 左上角 logo（取景框，同 @icon 图形；header 为拖拽手柄，见 makePanelDraggable）
    const logo = el("div", "pc-logo");
    logo.innerHTML =
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 64 64"> <defs> <linearGradient id="wa-logo-gradient" x1="0%" y1="0%" x2="100%" y2="100%"> <stop offset="0%" stop-color="#3B82F6" /> <stop offset="100%" stop-color="#1D4ED8" /> </linearGradient> </defs> <rect width="64" height="64" rx="18" fill="url(#wa-logo-gradient)" /> <g fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" > <path d="M17 25v-8h8" /> <path d="M39 17h8v8" /> <path d="M47 39v8h-8" /> <path d="M25 47h-8v-8" /> </g> <circle cx="32" cy="32" r="6" fill="#FDE047" /></svg>';
    const title = el("div", "pc-title");
    title.id = "pc-title";
    title.textContent = currentConv().title;
    const btns = el("div", "pc-header-btns");
    const btnConv = el("button", "pc-icon-btn");
    btnConv.id = "wa-conv-btn";
    btnConv.title = "会话列表";
    btnConv.innerHTML = svgIcon("menu");
    btnConv.addEventListener("click", toggleConvList);
    const btnNew = el("button", "pc-icon-btn");
    btnNew.title = "新对话";
    btnNew.innerHTML = svgIcon("plus");
    btnNew.addEventListener("click", newConversation);
    const btnCompact = el("button", "pc-icon-btn");
    btnCompact.title = "压缩上下文（把最早部分摘要化）";
    btnCompact.innerHTML = svgIcon("archive");
    btnCompact.addEventListener("click", async () => {
      const st = getState(activeConvId);
      if (st.streaming) {
        appendSystem("正在生成中，请稍候再压缩。", activeConvId);
        return;
      }
      if (st.compacting || btnCompact.disabled) return; // 防重入 + 按钮短暂禁用
      if (currentConv().messages.length < 3) {
        notify("历史太短，无需压缩", "warn"); // 空/短历史：toast 轻提示，不进消息区
        return;
      }
      st.compacting = true;
      btnCompact.disabled = true;
      setTimeout(() => {
        btnCompact.disabled = false;
      }, 2000); // 2s 内忽略重复点击
      appendSystem("⏳ 正在压缩历史…", activeConvId);
      const result = await compactHistory(
        activeConvId,
        resolveContextWindow(chatSettings.contextWindow)
      );
      st.compacting = false;
      if (result.ok) {
        appendSystem("✅ 历史已压缩（完整记录仍保留，模型侧使用摘要与有界近期上下文）。", activeConvId);
        notify("已压缩上下文", "success");
        renderMessages(activeConvId);
      } else {
        appendSystem("压缩失败，继续使用原始历史。", activeConvId);
      }
    });
    const btnSet = el("button", "pc-icon-btn");
    btnSet.title = "设置";
    btnSet.innerHTML = svgIcon("settings");
    btnSet.addEventListener("click", openSettings);
    const btnClose = el("button", "pc-icon-btn");
    btnClose.title = "关闭";
    btnClose.innerHTML = svgIcon("x");
    btnClose.addEventListener("click", togglePanel); // 统一走 togglePanel（关闭时隐藏回到底部按钮等）
    btns.append(btnConv, btnNew, btnCompact, btnSet, btnClose);
    header.append(logo, title, btns);
    // 页面内预览条：预览打开时显示当前预览文件名 + 「关闭预览」（预览关闭后隐藏；随面板提升到覆盖层之上，预览中仍可点）
    const prevBar = el("div", "wa-prev-bar");
    prevBar.id = "wa-prev-bar";
    prevBar.hidden = true;
    const prevBarName = el("span", "wa-prev-bar-name");
    prevBarName.id = "wa-prev-bar-name";
    const prevBarClose = el("button", "wa-prev-bar-close");
    prevBarClose.innerHTML = svgIcon("x") + "<span>关闭预览</span>";
    prevBarClose.title = "关闭页面内预览";
    prevBarClose.addEventListener("click", () => { if (inlinePreviewClose) inlinePreviewClose(); });
    prevBar.append(prevBarName, prevBarClose);
    // 页面选中内容状态栏（用户选中元素/文字时显示，可清除）
    // 标注操作（高亮/注释）由选区附近的上下文浮条承担（见 getSelBar/updateSelBar），不再放面板内
    const selectionBar = el("div", "pc-selection");
    selectionBar.id = "pc-selection";
    const selText = el("div", "pc-selection-text");
    const selClear = el("button", "pc-selection-clear");
    selClear.innerHTML = svgIcon("x");
    selClear.title = "清除选中上下文";
    selClear.addEventListener("click", () => {
      pageSelection = null;
      updateSelectionBar();
    });
    selectionBar.append(selText, selClear);
    // 附件缩略条：头部下方、消息区上方（截图/生成文件 → 点击滚动定位到对应消息）
    const attachStrip = el("div", "wa-attach-strip");
    attachStrip.id = "wa-attach-strip";
    // 滚动容器外包一层非滚动 wrap：滚动容器在其中 flex 填充，按钮 absolute 挂 wrap——
    // absolute 挂滚动容器内会随内容滚动（实测），挂非滚动 wrap 才固定右下角；wrap 是面板子元素，随面板拖动自动跟随
    const messagesWrap = el("div", "pc-messages-wrap");
    messagesWrap.id = "pc-messages-wrap";
    const messages = el("div", "pc-messages");
    messages.id = "pc-messages";
    // 消息内容容器（flex 布局承载消息）
    const msgsContent = el("div", "pc-msgs-content");
    msgsContent.id = "pc-msgs-content";
    messages.appendChild(msgsContent);
    messagesWrap.appendChild(messages);
    // 回到底部小按钮：未在底部时右下角显示，点击平滑滚到底部（挂 wrap，非滚动层）
    const scrollBtn = el("button", "pc-scroll-bottom");
    scrollBtn.id = "pc-scroll-bottom";
    scrollBtn.title = "滚动到底部";
    scrollBtn.innerHTML = svgIcon("down");
    scrollBtn.addEventListener("click", () => {
      getState(activeConvId).scrollPaused = false; // 回到底部后恢复流式自动跟随
      getState(activeConvId).autoScrollTop = null;
      messages.scrollTo({ top: messages.scrollHeight, behavior: "smooth" });
    });
    messagesWrap.appendChild(scrollBtn);
    // 用户实际滚动才更新 scrollPaused（滚离底部 → 暂停流式跟随；滚回底部 → 恢复）。
    // 放这里而非 updateScrollBottomBtn：面板打开/定位的被动重算不设 scrollPaused，
    // 否则「初始未滚」会被误判为「用户滚离」，打开面板的滚底逻辑被跳过
    messages.addEventListener("scroll", () => {
      const list = messagesEl();
      if (!list) return;
      updateAgentScrollState(list, getState(activeConvId));
      updateScrollBottomBtn();
    });
    const statsBar = el("div", "pc-stats-bar");
    statsBar.id = "pc-stats-bar";
    const footer = el("div", "pc-footer");
    const input = el("textarea", "pc-input");
    input.id = "pc-input";
    input.rows = 1;
    input.placeholder = "告诉我你想在这页面上做什么…";
    input.setAttribute("aria-label", "Web Agent 输入");
    bindAgentComposer({
      input,
      maxHeight: 120,
      onSubmit: sendMessage,
      onInput: () => {
        getState(activeConvId).draft = input.value; // 草稿随输入保存（切标签恢复）
        updateSendBtn();
      },
    });
    const send = el("button", "pc-send");
    send.id = "pc-send";
    send.textContent = "发送";
    send.addEventListener("click", () => {
      if (getState(activeConvId).streaming) {
        if (input.value.trim()) {
          const t = input.value.trim();
          input.value = "";
          autoResize(input);
          getState(activeConvId).draft = "";
          sendSteer(activeConvId, t);
        } else {
          // loading（停止）状态下再次点击：二次确认后才真正中止，避免误触中断生成
          openConfirm(
            "正在生成中，确认要停止吗？已生成的内容会保留。",
            () => {
              stopRun(activeConvId);
              updateSendBtn();
            },
            "确认停止"
          );
        }
        updateSendBtn();
      } else {
        sendMessage();
      }
    });
    footer.append(input, send);
    panel.append(header, prevBar, selectionBar, attachStrip, messagesWrap, statsBar, footer);
    // 面板入场动画（wa-panel-in，0.3s）结束后布局稳定：重定位「回到底部」按钮——
    // 动画期间 getBoundingClientRect 含 transform（translateY/scale），按中间态定位会偏，动画结束后需修正
    panel.addEventListener("animationend", (e) => {
      if (e.animationName === "wa-panel-in") updateScrollBottomBtn();
    });
    // 移动端键盘：visualViewport 变化（键盘弹起/收起、地址栏滚动）时抬升底栏 footer
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", updateMobileKeyboard);
      window.visualViewport.addEventListener("scroll", updateMobileKeyboard);
      updateMobileKeyboard();
    }
    // 设置弹窗
    const modal = el("div", "pc-overlay");
    modal.id = "pc-settings";
    const card = el("div", "pc-settings-card");
    card.innerHTML = `<header class="pc-settings-brand">
        <span class="pc-brand-mark" aria-hidden="true">${svgIcon("sparkles")}</span>
        <strong class="pc-brand-name">Web Assist</strong>
        <span class="pc-brand-context">插件设置</span>
        <span class="pc-version-badge">v0.4.1</span>
        <button class="pc-settings-close" type="button" title="关闭设置" aria-label="关闭设置">${svgIcon("x")}</button>
      </header>
      <div class="pc-settings-body">
        <section class="pc-config-status" aria-labelledby="pc-config-status-title">
          <div id="pc-config-status-title" class="pc-config-title">配置状态</div>
          <div id="pc-overview-model" class="pc-status-item">
            <span class="pc-status-icon">${svgIcon("cube")}</span>
            <span class="pc-status-copy"><strong class="pc-status-label">模型</strong><span id="pc-overview-model-value" class="pc-status-value">未配置</span></span>
          </div>
          <div id="pc-overview-server" class="pc-status-item">
            <span class="pc-status-icon">${svgIcon("server")}</span>
            <span class="pc-status-copy"><strong class="pc-status-label">服务</strong><span id="pc-overview-server-value" class="pc-status-value">未配置</span></span>
          </div>
          <div id="pc-overview-drive" class="pc-status-item">
            <span class="pc-status-icon">${svgIcon("cloud")}</span>
            <span class="pc-status-copy"><strong class="pc-status-label">Google Drive</strong><span id="pc-overview-drive-value" class="pc-status-value">未连接</span></span>
          </div>
        </section>

        <section class="pc-settings-section" aria-labelledby="pc-model-settings-title">
          <div class="pc-section-head">${svgIcon("cube")}<h2 id="pc-model-settings-title">模型与 API</h2><span id="pc-model-section-state" class="pc-section-state">未配置</span></div>
          <div class="pc-form-stack">
            <div class="pc-form-row"><label class="pc-field-label" for="pc-api-base">API Base</label><div class="pc-field-control"><input id="pc-api-base" class="pc-input-f" type="text" placeholder="https://api.deepseek.com/v1" spellcheck="false"/></div></div>
            <div class="pc-form-row"><label class="pc-field-label" for="pc-api-key">API Key</label><div class="pc-field-control"><input id="pc-api-key" class="pc-input-f" type="password" placeholder="sk-..." spellcheck="false"/></div></div>
            <div class="pc-form-row"><label class="pc-field-label" for="pc-model">主模型</label><div class="pc-field-control"><input id="pc-model" class="pc-input-f" type="text" placeholder="deepseek-chat" spellcheck="false"/><span class="pc-field-hint">建议填写非思考的快速模型，日常网页操作响应更快。</span></div></div>
            <div class="pc-form-row"><label class="pc-field-label" for="pc-xlate-model">翻译模型（可选）</label><div class="pc-field-control"><input id="pc-xlate-model" class="pc-input-f" type="text" placeholder="留空则与主模型相同" spellcheck="false"/></div></div>
            <div class="pc-form-row"><label class="pc-field-label" for="pc-vision-model">视觉模型（可选）</label><div class="pc-field-control"><input id="pc-vision-model" class="pc-input-f" type="text" placeholder="留空则截图直接内联给主模型" spellcheck="false"/><span class="pc-field-hint">主模型不支持图片时配置，截图将先由视觉模型解读。</span></div></div>
            <div class="pc-form-row"><label class="pc-field-label" for="pc-context-window">Context 窗口</label><div class="pc-field-control"><input id="pc-context-window" class="pc-input-f" type="number" placeholder="1000000" spellcheck="false"/><span class="pc-field-hint">token，0 或留空为默认 100 万；超过窗口 80% 自动压缩历史。</span></div></div>
            <div class="pc-form-row"><label class="pc-field-label" for="pc-max-turns">最大轮次</label><div class="pc-field-control"><input id="pc-max-turns" class="pc-input-f" type="number" placeholder="500" min="1" spellcheck="false"/><span class="pc-field-hint">用量总览中「轮次 x/上限」的上限，默认 500。仅显示，不打断运行。</span></div></div>
            <button id="pc-test-btn" class="pc-btn pc-test-button" type="button">测试连接</button>
            <div id="pc-settings-status" class="pc-settings-status" aria-live="polite"></div>
          </div>
        </section>

        <section class="pc-settings-section" aria-labelledby="pc-capabilities-title">
          <div class="pc-section-head">${svgIcon("puzzle")}<h2 id="pc-capabilities-title">能力开关</h2></div>
          <div class="pc-capability-list">
            <div class="pc-capability-row">
              <div class="pc-capability-copy"><strong class="pc-capability-title">启用 DOM 编辑工具组 <span class="pc-inline-code">add_element / remove_element / set_style / inject_css</span></strong><span class="pc-capability-desc">允许 Agent 改动页面结构</span></div>
              <label class="pc-switch" for="pc-dom-tools"><input id="pc-dom-tools" type="checkbox"/><span class="pc-switch-track"></span></label>
            </div>
            <div class="pc-capability-row pc-risk">
              <div class="pc-capability-copy"><strong class="pc-capability-title">启用 run_js 工具</strong><span class="pc-capability-desc">允许 Agent 执行任意页面 JS，能力强，请谨慎开启</span></div>
              <label class="pc-switch" for="pc-run-js"><input id="pc-run-js" type="checkbox"/><span class="pc-switch-track"></span></label>
            </div>
            <div class="pc-capability-row">
              <div class="pc-capability-copy"><strong class="pc-capability-title">显示用量总览</strong><span class="pc-capability-desc">输入框上方一行展示轮次 / 上下文 / 累计 token / 单轮耗时</span></div>
              <label class="pc-switch" for="pc-usage-stats"><input id="pc-usage-stats" type="checkbox"/><span class="pc-switch-track"></span></label>
            </div>
          </div>
        </section>

        <section class="pc-settings-section" aria-labelledby="pc-shortcuts-title">
          <div class="pc-section-head">${svgIcon("keyboard")}<h2 id="pc-shortcuts-title">快捷键与标注</h2></div>
          <div class="pc-shortcuts-layout">
            <div><div class="pc-subtitle">面板快捷键</div><div class="pc-shortcut-main"><input id="pc-shortcut-key" class="pc-input-f" type="text" placeholder="a 或 ctrl+shift+a" spellcheck="false"/><span class="pc-shortcut-suffix">打开/关闭</span></div></div>
            <div><div class="pc-subtitle">选中文本后的快捷操作</div><div class="pc-quick-grid">
              <label class="pc-quick-field"><span>翻译</span><input id="pc-sel-translate-key" class="pc-input-f" type="text" placeholder="alt+t" spellcheck="false"/></label>
              <label class="pc-quick-field"><span>高亮</span><input id="pc-sel-highlight-key" class="pc-input-f" type="text" placeholder="alt+y" spellcheck="false"/></label>
              <label class="pc-quick-field"><span>注释</span><input id="pc-sel-note-key" class="pc-input-f" type="text" placeholder="alt+n" spellcheck="false"/></label>
            </div></div>
          </div>
          <div class="pc-check-row"><input id="pc-host-selection" type="checkbox"/><label for="pc-host-selection">当前站点自行实现选中文本交互<small>隐藏脚本的选中操作条，改用上方快捷键；适合微信读书等已有划线/笔记功能的站点。</small></label></div>
          <div class="pc-select-grid">
            <div class="pc-select-field"><label for="pc-hl-engine">高亮引擎</label><select id="pc-hl-engine" class="pc-input-f"><option value="mark">mark 标记（兼容性最好）</option><option value="highlight">CSS Highlight（零 DOM 污染）</option></select></div>
            <div class="pc-select-field"><label for="pc-hl-color">高亮颜色</label><select id="pc-hl-color" class="pc-input-f"><option value="yellow">柔黄</option><option value="green">柔绿</option><option value="blue">柔蓝</option><option value="pink">柔粉</option></select></div>
            <div class="pc-select-field"><label for="pc-note-color">注释默认颜色</label><select id="pc-note-color" class="pc-input-f"><option value="yellow">柔黄</option><option value="green">柔绿</option><option value="blue">柔蓝</option><option value="pink">柔粉</option></select></div>
          </div>
        </section>

        <section class="pc-settings-section" aria-labelledby="pc-extensions-title">
          <div class="pc-section-head">${svgIcon("puzzle")}<h2 id="pc-extensions-title">自定义扩展</h2></div>
          <div class="pc-settings-tabs" role="tablist" aria-label="扩展配置导航">
            <button class="pc-settings-tab" type="button" role="tab" aria-selected="true" data-settings-target="pc-extension-prompt">Prompt</button>
            <button class="pc-settings-tab" type="button" role="tab" aria-selected="false" data-settings-target="pc-extension-tools">工具</button>
            <button class="pc-settings-tab" type="button" role="tab" aria-selected="false" data-settings-target="pc-extension-memory">记忆</button>
          </div>
          <div id="pc-extension-prompt" class="pc-extension-block">
            <div class="pc-extension-grid">
              <label class="pc-extension-field"><span>自定义 System Prompt</span><textarea id="pc-custom-prompt" class="pc-input-f pc-textarea" spellcheck="false" placeholder="例如：回答时先列要点再展开；操作页面先说明影响…"></textarea></label>
              <label class="pc-extension-field"><span>站点配置 · ${location.hostname}</span><textarea id="pc-custom-prompt-site" class="pc-input-f pc-textarea" spellcheck="false" placeholder="例如：本站回答必须引用页面内数据…"></textarea></label>
            </div>
          </div>
          <div id="pc-extension-tools" class="pc-extension-block">
            <div class="pc-extension-block-title"><strong>工具（JSON）</strong><span class="pc-extension-count">保存后立即生效</span></div>
            <div class="pc-extension-grid">
              <label class="pc-extension-field"><span>全局工具</span><textarea id="pc-global-tools" class="pc-input-f pc-textarea pc-tools-textarea" spellcheck="false" placeholder='[{"name":"my_global_tool","description":"全局工具说明","implementation":"async (args) => ({ ok: true })"}]'></textarea></label>
              <label class="pc-extension-field"><span>本站工具</span><textarea id="pc-site-tools" class="pc-input-f pc-textarea pc-tools-textarea" spellcheck="false" placeholder='[{"name":"my_site_tool","description":"本站工具说明","implementation":"async (args) => ({ ok: true })"}]'></textarea></label>
            </div>
          </div>
          <div id="pc-extension-memory" class="pc-extension-block">
            <div class="pc-extension-grid">
              <label class="pc-extension-field"><span>长期记忆 · 全局</span><textarea id="pc-memory" class="pc-input-f pc-textarea pc-memory-textarea" spellcheck="false" placeholder="- 用户偏好：TypeScript + pnpm&#10;- 全局常用流程说明…"></textarea></label>
              <label class="pc-extension-field"><span>长期记忆 · 本站</span><textarea id="pc-memory-site" class="pc-input-f pc-textarea pc-memory-textarea" spellcheck="false" placeholder="- 本站操作流程：定位回复区域后插入…"></textarea></label>
            </div>
          </div>
          <div class="pc-extension-help">${svgIcon("messageSquare")}<span>Agent 可在流程层及后用 memorize 自动追加，也可直接在此编辑。implementation 在页面上下文执行，可使用 document/window/fetch 与 __wa 辅助函数。</span></div>
        </section>

        <section class="pc-settings-section" aria-labelledby="pc-services-title">
          <div class="pc-section-head">${svgIcon("server")}<h2 id="pc-services-title">服务与备份</h2></div>
          <div class="pc-service-box">
            <div class="pc-service-head"><div><div class="pc-service-title">本地服务</div><div class="pc-service-meta">API 根地址；留空禁用服务端抓取、本地文件读写及对话落盘。启动：node tampermonkey.web-assist.server.js</div></div><span id="pc-server-status" class="pc-service-status-icon" title=""></span></div>
            <div class="pc-server-grid"><input id="pc-server-url" class="pc-input-f" type="text" placeholder="http://127.0.0.1:8787/remote/assist" spellcheck="false"/></div>
            <div class="pc-drive-actions"><button id="pc-server-backup" class="pc-btn pc-btn-primary" type="button">备份到 Server</button><button id="pc-server-restore" class="pc-btn" type="button">从 Server 恢复</button></div>
          </div>
          <div class="pc-service-box">
            <div class="pc-service-head"><div><div class="pc-service-title">Google Drive 备份</div><div class="pc-service-meta">OAuth 授权后可手动或自动备份配置与会话。</div></div><span id="pc-drive-status" class="pc-service-status-icon" title=""></span></div>
            <div id="pc-drive-code-row" class="pc-drive-code-row"><input id="pc-drive-code" class="pc-input-f" type="text" placeholder="授权后粘贴地址栏 URL 中 code= 的参数" spellcheck="false"/><button id="pc-drive-code-submit" class="pc-btn pc-btn-primary" type="button">提交</button></div>
            <div class="pc-drive-actions"><button id="pc-drive-connect" class="pc-btn pc-btn-primary" type="button">连接</button><button id="pc-drive-test" class="pc-btn" type="button">测试</button><button id="pc-drive-disconnect" class="pc-btn pc-btn-danger" type="button">断开</button></div>
            <div class="pc-drive-actions"><button id="pc-drive-backup" class="pc-btn pc-btn-primary" type="button">立即备份</button><button id="pc-drive-restore" class="pc-btn" type="button">从云端恢复</button></div>
            <div class="pc-check-row"><input id="pc-drive-auto" type="checkbox"/><label for="pc-drive-auto">会话变更后自动备份到 Google Drive</label></div>
          </div>
        </section>

        <div class="pc-autosave-bar"><span class="pc-autosave-dot" aria-hidden="true"></span><span>所有更改都会实时保存</span></div>
      </div>`;
    card.querySelector("#pc-test-btn").addEventListener("click", testConnection);
    const settingsClose = card.querySelector(".pc-settings-close");
    if (settingsClose) settingsClose.addEventListener("click", closeSettings);
    // 编辑即保存：文本类输入 debounce 自动应用（500ms）；开关 change 即时应用。
    // 中间态（快捷键非法 / tools JSON 未闭合）静默跳过该字段保留旧值，合法后下次自动保存生效
    const autoSaveSettings = debounce(applySettingsLive, 500);
    for (const id of ["pc-api-base", "pc-api-key", "pc-model", "pc-xlate-model", "pc-vision-model", "pc-server-url", "pc-context-window", "pc-max-turns", "pc-shortcut-key", "pc-sel-translate-key", "pc-sel-highlight-key", "pc-sel-note-key", "pc-global-tools", "pc-site-tools", "pc-memory", "pc-memory-site", "pc-custom-prompt", "pc-custom-prompt-site"]) {
      const inp = card.querySelector("#" + id);
      if (inp) {
        inp.addEventListener("input", autoSaveSettings);
        inp.addEventListener("blur", () => autoSaveSettings.flush());
      }
    }
    // 下拉（默认高亮/注释色）与开关：change 即时应用
    for (const id of ["pc-hl-color", "pc-note-color", "pc-hl-engine"]) {
      const sel = card.querySelector("#" + id);
      if (sel) sel.addEventListener("change", applySettingsLive);
    }
    const runJsChk = card.querySelector("#pc-run-js");
    if (runJsChk) runJsChk.addEventListener("change", applySettingsLive);
    const hostChk = card.querySelector("#pc-host-selection");
    if (hostChk) hostChk.addEventListener("change", applySettingsLive);
    const domChk = card.querySelector("#pc-dom-tools");
    if (domChk) domChk.addEventListener("change", applySettingsLive);
    const usageChk = card.querySelector("#pc-usage-stats");
    if (usageChk) usageChk.addEventListener("change", applySettingsLive);
    const driveAutoChk = card.querySelector("#pc-drive-auto");
    if (driveAutoChk) driveAutoChk.addEventListener("change", applySettingsLive);
    for (const tab of card.querySelectorAll(".pc-settings-tab")) {
      tab.addEventListener("click", () => {
        for (const peer of card.querySelectorAll(".pc-settings-tab")) peer.setAttribute("aria-selected", String(peer === tab));
        const target = card.querySelector("#" + tab.dataset.settingsTarget);
        if (target && typeof target.scrollIntoView === "function") target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
    // 强交互：设置弹窗不随点击外部关闭（仅右上角 ✕ / Esc 二次确认两个显式关闭路径）
    modal.appendChild(card);
    bindDriveUi(card); // Google Drive 备份区按钮/状态绑定（card 内 querySelector，不依赖 modal 挂载）
    bindServerBackupUi(card); // Server 备份/恢复按钮绑定
    // 二次确认弹层
    const confirmOverlay = el("div", "pc-overlay");
    confirmOverlay.id = "pc-confirm";
    const confirmCard = el("div", "pc-confirm-card");
    const confirmMsg = el("div", "pc-confirm-msg");
    confirmMsg.id = "pc-confirm-msg";
    const confirmRow = el("div", "pc-settings-row");
    const btnCancel = el("button", "pc-btn");
    btnCancel.textContent = "取消";
    btnCancel.addEventListener("click", closeConfirm);
    const btnExtra = el("button", "pc-btn pc-confirm-extra");
    btnExtra.id = "pc-confirm-extra";
    btnExtra.textContent = "不再提醒";
    btnExtra.addEventListener("click", () => {
      const cb = confirmExtraCallback;
      closeConfirm();
      if (cb) cb();
    });
    const btnOk = el("button", "pc-btn pc-btn-primary");
    btnOk.id = "pc-confirm-ok";
    btnOk.textContent = "确认";
    btnOk.addEventListener("click", () => {
      const cb = confirmCallback;
      closeConfirm();
      if (cb) cb();
    });
    confirmRow.append(btnCancel, btnExtra, btnOk);
    confirmCard.append(confirmMsg, confirmRow);
    confirmOverlay.appendChild(confirmCard);
    confirmOverlay.addEventListener("click", (e) => {
      if (e.target === confirmOverlay) closeConfirm();
    });
    // 注释输入弹窗（选中文本 → 📝 注释：色板 + 注释内容）
    const noteOverlay = el("div", "pc-overlay");
    noteOverlay.id = "wa-note-dialog";
    const noteCard = el("div", "pc-confirm-card wa-note-card");
    noteCard.innerHTML = `<div class="pc-settings-title">添加注释</div>
      <div class="wa-note-quote" id="wa-note-quote"></div>
      <textarea id="wa-note-text" class="pc-input-f pc-textarea" style="min-height:80px" placeholder="写点释义或想法…"></textarea>
      <div class="wa-swatches" id="wa-note-swatches"></div>
      <div class="pc-settings-row">
        <button id="wa-note-cancel" class="pc-btn">取消</button>
        <button id="wa-note-ok" class="pc-btn pc-btn-primary">保存</button>
      </div>`;
    const swatchesEl = noteCard.querySelector("#wa-note-swatches");
    // 初始 active 跟随设置默认注释色（openNoteDialog 打开时也会按 noteColor 纠正，避免创建期硬编码黄）
    const noteDefault = WA_HL_ORDER.includes(chatSettings.noteColor) ? chatSettings.noteColor : "blue";
    for (const c of WA_HL_ORDER) {
      const sw = el("button", "wa-swatch" + (c === noteDefault ? " pc-active" : ""));
      sw.style.background = WA_HL_COLORS[c];
      sw.dataset.color = c;
      sw.title = c;
      sw.addEventListener("click", () => {
        noteColor = c;
        for (const s of swatchesEl.children) s.classList.remove("pc-active");
        sw.classList.add("pc-active");
      });
      swatchesEl.appendChild(sw);
    }
    noteCard.querySelector("#wa-note-cancel").addEventListener("click", closeNoteDialog);
    noteCard.querySelector("#wa-note-ok").addEventListener("click", saveNoteDialog);
    noteOverlay.addEventListener("click", (e) => {
      if (e.target === noteOverlay) closeNoteDialog();
    });
    noteOverlay.appendChild(noteCard);
    // 会话列表下拉框（☰ 按钮触发；运行中可切换/新建——并行语义，切换不阻塞）
    const convDropdown = el("div");
    convDropdown.id = "wa-conv-dropdown";
    const convHead = el("div", "wa-conv-head");
    const convTitle = el("span");
    convTitle.textContent = "会话列表";
    convTitle.title = "点击切换 · 双击重命名 · 删除";
    const convClose = el("button", "pc-icon-btn");
    convClose.textContent = "✕";
    convClose.title = "关闭";
    convClose.addEventListener("click", closeConvList);
    convHead.append(convTitle, convClose);
    const convList = el("div", "wa-conv-list");
    convList.id = "wa-conv-list";
    convDropdown.append(convHead, convList);
    // 点击下拉框外部关闭（☰ 按钮自身的 toggle 单独处理）
    document.addEventListener("mousedown", (e) => {
      const dd = document.getElementById("wa-conv-dropdown");
      if (!dd || !dd.classList.contains("pc-open")) return;
      if (dd.contains(e.target)) return;
      if (e.target.closest && e.target.closest("#wa-conv-btn")) return;
      // 确认框是列表内删除/重命名派生的兄弟弹窗：在确认框上操作不关列表（删完由 deleteConv 刷新列表项）
      const ov = document.getElementById("pc-confirm");
      if (ov && ov.classList.contains("pc-open") && ov.contains(e.target)) return;
      closeConvList();
    });
    // 自定义工具管理弹窗（FAB 徽标触发：查看列表 / 配置 JSON 两视图）
    const toolsOverlay = el("div", "pc-overlay");
    toolsOverlay.id = "wa-tools-dialog";
    const toolsCard = el("div", "pc-settings-card wa-tools-dialog-card");
    toolsCard.innerHTML = `<div class="pc-settings-title"><span>自定义工具</span><button class="pc-settings-close" title="关闭">${svgIcon("x")}</button></div>
      <div class="pc-tools-tabs">
        <button id="wa-tools-tab-view" class="pc-tools-tab pc-active">${svgIcon("eye")}<span>查看</span></button>
        <button id="wa-tools-tab-config" class="pc-tools-tab">${svgIcon("edit")}<span>配置</span></button>
      </div>
      <div class="pc-settings-body" style="padding-top:8px">
        <div id="wa-tools-view" class="wa-tools-pane">
          <div id="wa-tools-list" class="wa-tools-list"></div>
        </div>
        <div id="wa-tools-config" class="wa-tools-pane" style="display:none">
          <label class="pc-label">全局工具（跨域名共享，JSON 数组）</label>
          <textarea id="wa-tools-global" class="pc-input-f pc-textarea" style="min-height:110px" spellcheck="false" placeholder='[{"name":"my_global_tool","description":"全局工具说明","implementation":"async (args) => {...}"}]'></textarea>
          <label class="pc-label">本站工具（仅当前域名 ${location.hostname}，JSON 数组）</label>
          <textarea id="wa-tools-site" class="pc-input-f pc-textarea" style="min-height:110px" spellcheck="false" placeholder='[{"name":"my_site_tool","description":"本站工具说明","implementation":"async (args) => {...}"}]'></textarea>
          <div class="pc-hint">implementation 为 async (args) => {...} 函数体字符串。JSON 合法时自动保存生效；编辑中间态（未闭合）暂不保存，切换 tab 也不覆盖草稿。也可在对话中让 Agent 用 save_skill 固化工具。</div>
        </div>
      </div>`;
    const toolsCloseBtn = toolsCard.querySelector(".pc-settings-close");
    if (toolsCloseBtn) toolsCloseBtn.addEventListener("click", closeToolsDialog);
    toolsCard.querySelector("#wa-tools-tab-view").addEventListener("click", () => switchToolsView("view"));
    toolsCard.querySelector("#wa-tools-tab-config").addEventListener("click", () => switchToolsView("config"));
    toolsOverlay.appendChild(toolsCard);
    toolsOverlay.addEventListener("click", (e) => {
      if (e.target === toolsOverlay) closeToolsDialog();
    });
    root.append(fab, panel, modal, confirmOverlay, noteOverlay, convDropdown, toolsOverlay);
    // 挂 documentElement（html）而非 body：软导航（SPA / mkdocs instant / 主题整 body 替换）会换掉
    // body 内容，挂 body 下的 UI 会被一起清掉、面板"消失"。html 元素不参与这些替换，UI 常驻；
    // 标注/锚点等页面内容标记丢失则由导航 watcher（installNavWatcher）重扫恢复
    document.documentElement.appendChild(root);
    updateStatsBar(); // 用量总览初始状态（root 挂载后元素才在文档树，getElementById 才可查）
    bindToolsConfig(); // 必须在挂载之后：getElementById 只在文档树中查找，未挂载的 textarea 查不到 → 编辑监听器不绑定 → 工具无法实时保存
    // 监听页面选中变化（节流记录），作为 LLM 上下文；mountChat 有挂载守卫，只注册一次
    // 注意：点击面板聚焦会触发浏览器清除选中（collapsed），此时不覆盖 pageSelection，
    // 选中上下文保留到用户显式清除（状态栏 ✕）或重新选中
    document.addEventListener(
      "selectionchange",
      debounce(() => {
        const sel = getCurrentSelection();
        if (sel) {
          // 捕获 Range 快照（浏览器清除选中/点击面板后仍可用，供高亮/注释标注）
          try {
            const s = window.getSelection();
            if (s && s.rangeCount > 0) sel.range = s.getRangeAt(0).cloneRange();
          } catch (e) {}
          pageSelection = sel;
        }
        updateSelectionBar();
        updateSelBar(); // 选区附近上下文浮条（基于实时选区显隐/定位）
      }, 200)
    );
    // 鼠标按下：标记「选择进行中」并隐藏选区浮条（选择过程不显示）；浮条自身按下不隐藏
    // （否则按钮的 mousedown 隐藏后浏览器不再派发 click，高亮/注释等按钮会失效）
    document.addEventListener("mousedown", (e) => {
      selSelecting = true;
      if (e.target && e.target.closest && e.target.closest("#wa-sel-bar")) return;
      hideSelBar();
    });
    // 鼠标抬起：选择结束，立即刷新选区浮条（此时选区已确定，浮条才弹出）；
    // 点击浮条自身按钮不重弹（操作完成后浮条由对应动作隐藏）
    document.addEventListener("mouseup", (e) => {
      selSelecting = false;
      if (e.target && e.target.closest && e.target.closest("#wa-sel-bar")) return;
      updateSelBar();
    });
    bindShortcut(); // 快捷键开关面板（可配置）
    bindSelectionShortcuts(); // 选中动作快捷键（翻译/高亮/注释，宿主站点让位时的替代入口）
    bindEscapeClose(); // Esc 取消弹框
    bindEnterKeys(); // Enter 确认（确认框/设置保存/编辑保存）
    // 浮动布局：FAB 图标可拖动（位置持久化，GM 跨域名共享）；面板可拖动（header 手柄，位置持久化）；
    // 面板作为弹框打开时按 FAB 智能定位（用户拖过则用摆放位置，见 positionPanel）
    makeDraggable(fab, fab, {
      origin: "offset",
      onDragEnd: () => {
        lastFabDragEnd = Date.now(); // 抑制拖动结束后的 click（浏览器仍会为 mousedown+mouseup 派发 click）
        chatSettings.fabPos = { x: fab.offsetLeft, y: fab.offsetTop };
        saveSettings({ fabPos: chatSettings.fabPos });
        positionPanel(); // 面板若打开，重新定位（用户拖过则保持摆放位置，否则跟随 FAB）
      },
    });
    makeDraggable(header, panel, {
      origin: "offset",
      margin: 8,
      resetPos: false,
      onDragEnd: () => {
        chatSettings.panelPos = { x: panel.offsetLeft, y: panel.offsetTop };
        saveSettings({ panelPos: chatSettings.panelPos });
      },
    });
    makePanelResizable(panel); // 右下角 resize 手柄（尺寸持久化 panelSize）
    applyFabPos();
    // 窗口 resize：手动定位过的 FAB clamp 回可视区；面板若正打开则重新智能定位
    window.addEventListener("resize", () => {
      const fabEl = document.getElementById("webassist-fab");
      if (fabEl && fabEl.style.left) {
        const fw = fabEl.offsetWidth || 54;
        const fh = fabEl.offsetHeight || 54;
        fabEl.style.left = clamp(parseFloat(fabEl.style.left) || 0, 0, Math.max(0, window.innerWidth - fw)) + "px";
        fabEl.style.top = clamp(parseFloat(fabEl.style.top) || 0, 0, Math.max(0, window.innerHeight - fh)) + "px";
      }
      const panelEl = document.getElementById("webassist-panel");
      if (panelEl && panelEl.classList.contains("pc-open")) positionPanel();
      clampInlineToViewport();
      updateScrollBottomBtn(); // 消息区高度变化后同步「回到底部」按钮状态
      updateSelBar(); // 窗口缩放后选中文本位置变化，浮条跟随
      relayoutAnchorIcons(); // 缩放后翻译/注释锚点图标（fixed 坐标）跟随选中内容
    });
    // 记录鼠标最后位置：选区浮条定位时综合「选中文本 + 鼠标位置」（见 selBarAnchor）
    document.addEventListener("mousemove", (e) => {
      lastMousePos = { x: e.clientX, y: e.clientY };
    }, { passive: true });
    // 标注交互：点击 mark 弹注释气泡；点击气泡外关闭。
    // 对话锚点标记：点击打开/恢复该段落的 inline 对话。
    // 注意：inline 对话为强交互，不支持点击外部区域关闭（仅 ✕ 按钮 / Esc 两个显式关闭路径）。
    document.addEventListener("click", (e) => {
      const anc = e.target.closest && e.target.closest(".wa-anchor");
      if (anc) {
        hideAnnBubble();
        const id = anc.dataset.waAnchor;
        if (id) openAnchorConversation(id);
        return;
      }
      const xt = e.target.closest && e.target.closest(".wa-xlate, .wa-xlate-anchor");
      if (xt) {
        hideAnnBubble();
        hideXlateBubble();
        const id = xt.dataset.waXlate;
        if (id) openXlateCard(null, id);
        return;
      }
      const noteA = e.target.closest && e.target.closest(".wa-note-anchor");
      if (noteA) {
        hideAnnBubble();
        showBubbleForMark(noteA, e);
        return;
      }
      const bubble = document.getElementById("wa-ann-bubble");
      if (bubble && bubble.style.display !== "none" && !bubble.contains(e.target)) hideAnnBubble();
      const xb = document.getElementById("wa-xlate-bubble");
      if (xb && xb.style.display !== "none" && !xb.contains(e.target)) hideXlateBubble();
      const mark = e.target.closest && e.target.closest(".wa-hl");
      if (mark) showBubbleForMark(mark, e);
    });
    // 标注 hover：悬停 mark 显示操作浮条（编辑/加注释/删除）；离开 mark 或浮条延迟隐藏。
    // 进入浮条本身时清除隐藏定时器（鼠标从 mark 穿过浮条间隙移动时，间隙处 mouseout 已安排了隐藏，
    // 到达浮条若不取消会在 200ms 后误隐藏）
    document.addEventListener("mouseover", (e) => {
      const mark = e.target.closest && e.target.closest(".wa-hl");
      if (mark) {
        showHlActs(mark);
        // mark 引擎视觉连续化：hover 任一段，同标注其余段一起提亮（多段 mark 视觉连成一条）
        const id = mark.dataset.waHl;
        if (id) {
          for (const m of document.querySelectorAll(`mark.wa-hl[data-wa-hl="${CSS.escape(id)}"]`)) m.classList.add("wa-hl-active");
        }
        return;
      }
      const anc = e.target.closest && e.target.closest(".wa-anchor");
      if (anc) {
        showAnchorActs(anc);
        return;
      }
      const xt = e.target.closest && e.target.closest(".wa-xlate, .wa-xlate-anchor");
      if (xt) {
        // hover 翻译标记/锚点：直接显示内容气泡（替代原操作浮条），并隐藏高亮浮条避免重叠
        hideHlActs();
        showXlateBubble(xt);
        return;
      }
      // 注释锚点 icon：hover 直接显示注释气泡
      const noteA = e.target.closest && e.target.closest(".wa-note-anchor");
      if (noteA) {
        hideHlActs();
        hideXlateBubble();
        showBubbleForMark(noteA, e);
        return;
      }
      if (e.target.closest && e.target.closest("#wa-hl-acts") && hlActsTimer) {
        clearTimeout(hlActsTimer);
        hlActsTimer = null;
      }
      if (e.target.closest && e.target.closest("#wa-xlate-bubble") && xlateBubbleTimer) {
        clearTimeout(xlateBubbleTimer);
        xlateBubbleTimer = null;
      }
      if (e.target.closest && e.target.closest("#wa-ann-bubble") && annBubbleTimer) {
        clearTimeout(annBubbleTimer);
        annBubbleTimer = null;
      }
    });
    document.addEventListener("mouseout", (e) => {
      // target 在 mark/锚点/hover 浮条/翻译气泡内时处理（浮条不在 .wa-hl 内，需一并判断）
      const inHl =
        e.target.closest &&
        (e.target.closest(".wa-hl") || e.target.closest(".wa-anchor") || e.target.closest(".wa-xlate") ||
          e.target.closest(".wa-xlate-anchor") || e.target.closest(".wa-note-anchor") ||
          e.target.closest("#wa-hl-acts") || e.target.closest("#wa-xlate-bubble") || e.target.closest("#wa-ann-bubble"));
      if (!inHl) return;
      const rt = e.relatedTarget;
      if (rt && rt.closest && (rt.closest(".wa-hl") || rt.closest(".wa-anchor") || rt.closest(".wa-xlate") ||
          rt.closest(".wa-xlate-anchor") || rt.closest(".wa-note-anchor") ||
          rt.closest("#wa-hl-acts") || rt.closest("#wa-xlate-bubble") || rt.closest("#wa-ann-bubble"))) return; // 移入 mark/锚点/浮条/气泡内部
      scheduleHideHlActs();
      scheduleHideXlateBubble();
      scheduleHideAnnBubble();
      // 清除 hover 联动提亮（同标注多段 mark 同时取消高亮态）
      for (const m of document.querySelectorAll("mark.wa-hl-active")) m.classList.remove("wa-hl-active");
    });
    // 滚动：气泡跟随 mark；选区浮条/hover 浮条随滚动隐藏（避免错位）
    document.addEventListener(
      "scroll",
      () => {
        const bubble = document.getElementById("wa-ann-bubble");
        if (bubble && bubble.style.display !== "none") {
          if (!bubbleMark || !document.contains(bubbleMark)) {
            hideAnnBubble();
          } else {
            positionBubbleAt(bubble, bubbleMark);
          }
        }
        const xb = document.getElementById("wa-xlate-bubble");
        if (xb && xb.style.display !== "none") {
          if (!xlateBubbleMark || !document.contains(xlateBubbleMark)) {
            hideXlateBubble();
          } else {
            positionFloat(xb, xlateBubbleMark.getBoundingClientRect(), { gap: 8 });
          }
        }
        // 选区浮条：滚动时跟随选中文本（选区视口坐标随滚动变化，重新定位到右上角；选区失效自动隐藏）
        updateSelBar();
        relayoutAnchorIcons(); // 翻译/注释锚点图标（fixed 坐标）随滚动更新
        hideHlActs();
      },
      true
    );
    renderAnnotationsWithRetry(); // 恢复本页持久化标注（首次 + 2s/6s 补扫）
    watchUrlChanges(); // SPA 路由变化时重渲染标注
    // 跨页面消息提示：挂载时检查一次未读（对方页面发的消息），notify 提示用户让 agent 查看
    //（只挂载时查一次，不轮询不打扰；之后的消息靠每次请求的 <system-reminder> 注入或 cross_page inbox 主动查）
    setTimeout(() => {
      const hostname = location.hostname;
      const box = crossMailboxLoad();
      const unread = Object.keys(box).filter((id) => (box[id].to === "*" || box[id].to === hostname) && !box[id].read.includes(hostname));
      if (unread.length) {
        const froms = [...new Set(unread.map((id) => box[id].from))].join("、");
        notify(`📨 收到 ${unread.length} 条跨页面消息（来自 ${froms}），可在对话中让我查看`, "info");
      }
    }, 1500);
    renderMessages();
    updateToolsBadge(); // 有自定义工具时在 FAB 右上角显示工具徽标
    // 通知页面脚本 web-assist 已就绪（供 __wa.registerTools 调用方等待加载时序：
    // 两个脚本同为 document-end，执行顺序不定，注册方应先监听本事件再注册）
    document.dispatchEvent(new CustomEvent("wa-ready", { detail: { tools: customTools.length } }));
    return true;
  }

  // ---------- J. 启动 ----------
  function bootChat() {
    loadSettings();
    loadConversations();
    // 激活会话指针：初始 = 持久化的 currentId（刷新恢复；不存在时 currentConv() 会自动新建并回填）
    activeConvId = convData.currentId;
    ensurePageHelpers();
    installNetHook(); // 网络 hook（幂等：document-start 已注入则跳过；此处兜底非 document-start 注入场景）
    installNetObserver(); // DOM/点击观察（DOMContentLoaded 后 body 就绪才可 observe）
    compileCustomTools();
    crossHeartbeatPing(location.hostname); // 跨页面通信心跳（peers 探测用）
    const mounted = mountChat();
    installSettingsSync(); // GM 全局/站点配置跨 Tab 实时同步（当前聚焦输入框保留本地草稿）
    // 长程任务存档恢复提示：检测到未完成任务存档时告知用户（agent 侧恢复提示已由 buildSystemPrompt 注入）
    if (mounted && taskStateResumeHint()) {
      setTimeout(() => notify("检测到本对话存在未完成任务存档，可让 Agent 用 var_load 恢复上次进度", "info"), 800);
    }
    // 超过上限被 prune 删除的会话提示（刷新加载阶段 UI 未挂载，此处补发）
    if (mounted && pendingPruneNotice) {
      setTimeout(() => {
        notify(pendingPruneNotice, "warn");
        pendingPruneNotice = null;
      }, 900);
    }
    // 可插拔 server 探测（fire-and-forget，不阻塞启动；配置了 serverUrl 才探测）
    setTimeout(() => probeServerHealth(), 800);
    // server 心跳：周期重探，断联自动拔出工具 / 恢复自动重连补同步（未配置 serverUrl 时 probe 直接返回，开销≈0）
    setInterval(() => probeServerHealth(), SERVER_HEARTBEAT_MS);
    // 软导航自愈（SPA / instant-loading：页面整 body 替换 / head 清理后恢复 UI 样式与标注）
    installNavWatcher();
    const maskedKey = chatSettings.apiKey ? chatSettings.apiKey.slice(0, 6) + "…" : "(空)";
    console.log(
      `[web-assist] 启动 apiBase=${chatSettings.apiBase || "(空)"} model=${chatSettings.model || "(空)"} 自定义工具=${customTools.length} run_js=${chatSettings.runJsEnabled ? "开" : "关"} 已挂载=${mounted}`
    );
    // 未配置 LLM 时不主动弹设置页（避免全站脚本每次加载都打扰）；由使用路径引导：runAgent 检测到缺配置时 openSettings
  }
  // 软导航自愈（SPA / instant-loading）：整页刷新会重跑脚本不用管；pushState 软导航不触发 popstate，
  // 用「popstate + 轮询 location」双通道检测。检测到 body/head 被替换后：重挂 UI / 重注入样式 / 重扫标注。
  // 会话/消息/标注数据都在 JS 内存 + localStorage，天然跨页保留（无需额外持久化）。
  let navSigCache = "";
  let navSigInited = false;
  function navSig() {
    // 不含 hash：同页锚点跳转不换正文，标注仍在，不必触发重扫
    return location.pathname + location.search;
  }
  function onSoftNavigation() {
    const sig = navSig();
    if (!navSigInited) {
      navSigInited = true;
      navSigCache = sig;
      return;
    }
    if (sig === navSigCache) return;
    navSigCache = sig;
    // 极端替换（整 <html> 重建，等价刷新）：root 没了 → 从当前内存状态重挂
    if (!document.getElementById("webassist-root")) mountChat();
    injectStyle(); // 幂等：head 被换 / 被 instant 的 head 清理删掉后重建
    // 失效的选中上下文（range 指向已断开节点）清空，浮条随之隐藏
    if (
      pageSelection &&
      pageSelection.range &&
      pageSelection.range.commonAncestorContainer &&
      !pageSelection.range.commonAncestorContainer.isConnected
    ) {
      pageSelection = null;
    }
    try { hideSelBar(); } catch (e) {}
    renderAnnotationsWithRetry(); // 标注 / 锚点对话 / 翻译重扫到新正文（含 2s/6s 补扫懒加载内容）
  }
  function installNavWatcher() {
    window.addEventListener("popstate", onSoftNavigation); // back/forward 立即触发
    onSoftNavigation(); // 立即建立基线（首个事件若发生在导航后才触发，会被误判为"初始"而跳过恢复）
    setInterval(onSoftNavigation, 600); // pushState 无事件，轮询兜底（字符串比对，开销≈0）
  }
  if (document.readyState === "loading") {
    // document-start：先注入网络 hook（不依赖 DOM，先于页面 JS 包装 fetch/XHR，拦截解析期间的早期请求），
    // UI 与 DOM 观察等 DOMContentLoaded 后由 bootChat 初始化（环境确定，稳定性与 document-end 一致）
    installNetHook();
    document.addEventListener("DOMContentLoaded", bootChat);
  } else {
    bootChat();
  }
})();
